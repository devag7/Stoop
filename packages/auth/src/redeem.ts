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
 * ## Why not better-auth's sign-up endpoint
 *
 * It refuses outright when `SIGNUP_ENABLED` is off — which is precisely the
 * install where invitations are the only way in. So this uses better-auth's own
 * password hasher and adapter (the same calls its sign-up handler makes) and
 * skips only the switch, not the scheme.
 */

import { type Database, and, eq, invitations, users, withWorkspaceScope } from '@sprintwire/db';
import { errors } from '@sprintwire/shared';
import { z } from 'zod';

import { acceptInvitation, hashInvitationToken } from './organization.js';

/** The slice of better-auth's context this needs. Structural, so tests can fake it. */
export interface RedeemAuthContext {
  password: {
    hash(password: string): Promise<string>;
    config: { minPasswordLength: number; maxPasswordLength: number };
  };
  internalAdapter: {
    findUserByEmail(email: string): Promise<{ user: { id: string } } | null>;
    createUser(
      user: { email: string; name: string; emailVerified: boolean },
      context?: { method: string },
    ): Promise<{ id: string } | null>;
    linkAccount(account: {
      userId: string;
      providerId: string;
      issuer: string;
      accountId: string;
      password: string;
    }): Promise<unknown>;
  };
}

export const redeemInvitationSchema = z.object({
  workspaceId: z.uuid(),
  token: z.string().min(16).max(256),
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().toLowerCase().pipe(z.email()),
  password: z.string(),
});

export type RedeemInvitationInput = z.input<typeof redeemInvitationSchema>;

/**
 * The issuer better-auth derives for a local password account.
 *
 * Seeded accounts use the same string (see `packages/db/src/seed.ts`); a
 * different one produces a row the credential provider cannot find, which
 * presents as "wrong password" for a password that is correct.
 */
const LOCAL_CREDENTIAL_ISSUER = 'local:credential';

export async function redeemInvitation(
  db: Database,
  auth: RedeemAuthContext,
  input: RedeemInvitationInput,
  now: Date = new Date(),
): Promise<{ userId: string; workspaceId: string }> {
  const parsed = redeemInvitationSchema.safeParse(input);
  if (!parsed.success) throw errors.invalid('Some values were not valid.');
  const data = parsed.data;

  const { minPasswordLength, maxPasswordLength } = auth.password.config;
  if (data.password.length < minPasswordLength || data.password.length > maxPasswordLength) {
    throw errors.invalid(
      `Use a password between ${minPasswordLength} and ${maxPasswordLength} characters.`,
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
  const existing = await auth.internalAdapter.findUserByEmail(data.email);
  if (existing?.user) {
    throw errors.conflict('An account already exists for this address. Sign in to accept.', {
      reason: 'account_exists',
    });
  }

  // Hashed before the user row exists, as better-auth's own sign-up does, so a
  // hasher failure cannot leave an account with no password behind.
  const hash = await auth.password.hash(data.password);

  const user = await auth.internalAdapter.createUser(
    { email: data.email, name: data.name, emailVerified: true },
    { method: 'email-password' },
  );
  if (!user) throw errors.internal('the account could not be created');

  await auth.internalAdapter.linkAccount({
    userId: user.id,
    providerId: 'credential',
    issuer: LOCAL_CREDENTIAL_ISSUER,
    accountId: user.id,
    password: hash,
  });

  // `createUser` goes through better-auth's adapter, which is not ours to trust
  // with a field it may normalise; set verification explicitly as well.
  await db.update(users).set({ emailVerified: true }).where(eq(users.id, user.id));

  const membership = await withWorkspaceScope(db, data.workspaceId, (tx) =>
    acceptInvitation(
      tx as unknown as Database,
      { token: data.token, userId: user.id, email: data.email },
      now,
    ),
  );

  return { userId: user.id, workspaceId: membership.workspaceId };
}
