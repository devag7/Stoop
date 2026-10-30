/**
 * Turning an invitation into an account, for somebody who has none.
 *
 * ## Why this exists at all
 *
 * Email-and-password sign-up requires the address to be verified before a
 * session is ever issued, and a stock install has no mail server to send the
 * verification link. So a person who opens an invite link and signs up the
 * ordinary way creates an account they can never sign in to. For an existing
 * account `invitation.accept` is enough; for a new one, this is the only path.
 *
 * ## Why the invitation counts as verification
 *
 * An admin typed this exact address and handed its holder a link carrying a
 * 256-bit token bound to it. Redeeming that token for that address is the admin
 * vouching for it — the same trust any invite link carries, and no weaker than a
 * verification email the admin could equally have forwarded. The limits are
 * exact: the token must match a *pending*, *unexpired* invitation, the email
 * must be the invited one, and an address that already has an account is
 * refused rather than taken over.
 *
 * ## Why the admin API, not GoTrue's sign-up
 *
 * Sign-up refuses outright when it is switched off (no mail, or
 * `SIGNUP_ENABLED=false`), which is precisely the install where invitations
 * are the only way in, and it would send a confirmation email the invitation
 * already stands in for. So the account is created through GoTrue's admin API,
 * already confirmed, and the profile trigger (migration 0003) makes its
 * `users` row.
 */

import {
  type Database,
  type GoTrueAdmin,
  GoTrueError,
  and,
  eq,
  invitations,
  isNull,
  sql,
  users,
  withWorkspaceScope,
} from '@stoop/db';
import { errors } from '@stoop/shared';
import { z } from 'zod';

import { acceptInvitation, hashInvitationToken } from './organization.js';

/**
 * Password length, as GoTrue enforces it: 12 is GOTRUE_PASSWORD_MIN_LENGTH in
 * every stack, and 72 bytes is bcrypt's limit, past which GoTrue refuses.
 */
export const PASSWORD_LENGTH = { min: 12, max: 72 } as const;

export const redeemInvitationSchema = z.object({
  workspaceId: z.uuid(),
  token: z.string().min(16).max(256),
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().toLowerCase().pipe(z.email()),
  password: z.string(),
});

export type RedeemInvitationInput = z.input<typeof redeemInvitationSchema>;

export async function redeemInvitation(
  db: Database,
  gotrue: GoTrueAdmin,
  input: RedeemInvitationInput,
  now: Date = new Date(),
): Promise<{ userId: string; workspaceId: string }> {
  const parsed = redeemInvitationSchema.safeParse(input);
  if (!parsed.success) throw errors.invalid('Some values were not valid.');
  const data = parsed.data;

  const bytes = Buffer.byteLength(data.password, 'utf8');
  if (data.password.length < PASSWORD_LENGTH.min || bytes > PASSWORD_LENGTH.max) {
    throw errors.invalid(
      `Use a password between ${PASSWORD_LENGTH.min} and ${PASSWORD_LENGTH.max} characters.`,
    );
  }

  // Checked before any account exists. `invitations` is policed by row-level
  // security, so the lookup runs inside the named workspace's scope; knowing a
  // workspace id grants nothing without a token whose digest matches.
  const invitation = await withWorkspaceScope(db, data.workspaceId, async (tx) => {
    const [row] = await tx
      .select({
        email: invitations.email,
        status: invitations.status,
        expiresAt: invitations.expiresAt,
      })
      .from(invitations)
      .where(
        and(
          eq(invitations.workspaceId, data.workspaceId),
          eq(invitations.token, hashInvitationToken(data.token)),
        ),
      )
      .limit(1);
    return row;
  });

  // One answer for "no such token", "already used" and "revoked". The link is a
  // bearer credential, and telling a wrong one apart from a spent one helps
  // nobody but somebody guessing.
  if (!invitation || invitation.status !== 'pending') throw errors.notFound('invitation');
  if (invitation.expiresAt.getTime() <= now.getTime()) {
    throw errors.conflict('That invitation has expired. Ask for a new one.', { reason: 'expired' });
  }
  if (invitation.email.toLowerCase() !== data.email) {
    throw errors.forbidden('use this invitation — it was sent to a different address');
  }

  // An address that already has an account signs in and accepts. Creating
  // anything here would be taking that account over with a new password.
  const accountExists = () =>
    errors.conflict('An account already exists for this address. Sign in to accept.', {
      reason: 'account_exists',
    });
  const [profile] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(sql`lower(${users.email}) = ${data.email}`, isNull(users.deletedAt)))
    .limit(1);
  if (profile) throw accountExists();

  let userId: string;
  try {
    const created = await gotrue.createUser({
      email: data.email,
      password: data.password,
      emailConfirm: true,
      name: data.name,
    });
    userId = created.id;
  } catch (error) {
    if (error instanceof GoTrueError) {
      // An account GoTrue has and Stoop has no profile for yet still belongs
      // to somebody.
      if (error.code === 'email_exists' || error.code === 'user_already_exists') {
        throw accountExists();
      }
      if (error.code === 'weak_password' || error.status === 422) {
        throw errors.invalid(error.message);
      }
    }
    throw error;
  }

  try {
    const membership = await withWorkspaceScope(db, data.workspaceId, (tx) =>
      acceptInvitation(
        tx as unknown as Database,
        { token: data.token, userId, email: data.email },
        now,
      ),
    );
    return { userId, workspaceId: membership.workspaceId };
  } catch (error) {
    // Not left behind: an account that exists but could not join would be a
    // stranger with a password, and the invitation is still there to retry.
    await gotrue.deleteUser(userId).catch(() => {});
    await db
      .delete(users)
      .where(eq(users.id, userId))
      .catch(() => {});
    throw error;
  }
}
