/**
 * Workspace membership.
 *
 * This file holds the invariants the procedure layer cannot express as a
 * permission check — chiefly: **a workspace always has at least one owner**.
 * Role checks (may this caller manage members at all?) stay in `@sprintwire/api`
 * where every entry point already passes through them; duplicating them here
 * would create a second place to forget one.
 *
 * Every failure leaves as a typed `AppError` carrying a stable code and a
 * message written for the person who hit it, so the tRPC error formatter, the
 * REST facade and the agent's retry loop all get the same answer.
 */

import { createHash, randomBytes } from 'node:crypto';
import {
  type Database,
  type Invitation,
  type Member,
  type Transaction,
  type Workspace,
  and,
  eq,
  invitations,
  isNull,
  members,
  teamMembers,
  workspaces,
} from '@sprintwire/db';
import { AppError, type Role, errors } from '@sprintwire/shared';
import { z } from 'zod';

/* -------------------------------------------------------------------------- */
/*  Shapes                                                                     */
/* -------------------------------------------------------------------------- */

/** Default lifetime of an invitation link. */
export const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const INVITATION_SECRET_BYTES = 32;

const slug = z
  .string()
  .trim()
  .min(2)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, numbers and single hyphens.');

const workspaceRole = z.enum(['owner', 'admin', 'member', 'guest']);

/**
 * Addresses are normalized *before* validation, not after: an invitation pasted
 * out of a spreadsheet arrives with whitespace and mixed case, and the stored
 * form has to be the one `acceptInvitation` will compare against.
 */
const emailAddress = z.string().trim().toLowerCase().pipe(z.email());

/**
 * An invitation as anyone is allowed to see it. The `token` column holds a
 * digest, and even that is withheld — a list endpoint has no use for it.
 */
export type InvitationSummary = Omit<Invitation, 'token'>;

function toInvitationSummary(row: Invitation): InvitationSummary {
  const { token: _digest, ...rest } = row;
  return rest;
}

/** Invitation tokens are stored the same way API tokens are: digest only. */
export function hashInvitationToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/* -------------------------------------------------------------------------- */
/*  Errors                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * The last-owner guard.
 *
 * Demoting or deactivating the final owner would leave a workspace that nobody
 * can delete, rename, or hand over — an unrecoverable state, since `owner` is
 * the only role that can grant `owner`. Refused rather than repaired.
 */
export function lastOwnerError(workspaceId: string, userId: string): AppError {
  return errors.conflict(
    'This is the only owner of the workspace. Make someone else an owner first.',
    { workspaceId, userId, reason: 'last_owner' },
  );
}

/** Postgres unique-violation, surfaced as a conflict rather than a 500. */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '23505'
  );
}

function invalid(message: string, error: z.ZodError): AppError {
  return new AppError('VALIDATION_FAILED', message, {
    details: { fieldErrors: error.flatten().fieldErrors },
  });
}

/* -------------------------------------------------------------------------- */
/*  Create workspace                                                           */
/* -------------------------------------------------------------------------- */

export const createWorkspaceSchema = z.object({
  organizationId: z.uuid(),
  name: z.string().trim().min(1).max(120),
  slug,
  /** The creator. Becomes the workspace's first owner, in the same transaction. */
  createdById: z.uuid(),
  description: z.string().trim().max(2000).optional(),
  timezone: z.string().trim().min(1).max(64).default('UTC'),
});

export type CreateWorkspaceInput = z.input<typeof createWorkspaceSchema>;

export interface CreateWorkspaceResult {
  workspace: Workspace;
  membership: Member;
}

/**
 * Create a workspace and seat its creator as owner.
 *
 * Both writes happen in one transaction: a workspace that exists with no owner
 * is exactly the state `lastOwnerError` protects against, so it must never be
 * reachable, not even for the width of a failed second insert.
 */
export async function createWorkspace(
  db: Database,
  input: CreateWorkspaceInput,
): Promise<CreateWorkspaceResult> {
  const parsed = createWorkspaceSchema.safeParse(input);
  if (!parsed.success) throw invalid('That workspace could not be created.', parsed.error);
  const data = parsed.data;

  try {
    return await db.transaction(async (tx) => {
      const [workspace] = await tx
        .insert(workspaces)
        .values({
          organizationId: data.organizationId,
          name: data.name,
          slug: data.slug,
          description: data.description ?? null,
          timezone: data.timezone,
          createdById: data.createdById,
        })
        .returning();

      if (!workspace) throw errors.internal('workspace insert returned no row');

      const [membership] = await tx
        .insert(members)
        .values({
          workspaceId: workspace.id,
          userId: data.createdById,
          role: 'owner',
        })
        .returning();

      if (!membership) throw errors.internal('owner membership insert returned no row');
      return { workspace, membership };
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (isUniqueViolation(error)) {
      throw errors.conflict(`The workspace address "${data.slug}" is already taken.`, {
        slug: data.slug,
      });
    }
    throw error;
  }
}

/* -------------------------------------------------------------------------- */
/*  Invitations                                                                */
/* -------------------------------------------------------------------------- */

export const inviteMemberSchema = z.object({
  workspaceId: z.uuid(),
  email: emailAddress,
  role: workspaceRole.default('member'),
  invitedById: z.uuid(),
  /** Teams the invitee joins the moment they accept. */
  teamIds: z.array(z.uuid()).default([]),
  message: z.string().trim().max(1000).optional(),
  ttlMs: z
    .number()
    .int()
    .positive()
    .max(90 * 24 * 60 * 60 * 1000)
    .default(INVITATION_TTL_MS),
});

export type InviteMemberInput = z.input<typeof inviteMemberSchema>;

export interface InviteMemberResult {
  invitation: InvitationSummary;
  /**
   * The plaintext invitation token, returned exactly once so the caller can put
   * it in an email. It is stored hashed and is single-use — see
   * {@link acceptInvitation}.
   */
  token: string;
}

export async function inviteMember(
  db: Database,
  input: InviteMemberInput,
  now: Date = new Date(),
): Promise<InviteMemberResult> {
  const parsed = inviteMemberSchema.safeParse(input);
  if (!parsed.success) throw invalid('That invitation could not be sent.', parsed.error);
  const data = parsed.data;

  const token = randomBytes(INVITATION_SECRET_BYTES).toString('base64url');

  try {
    const [row] = await db
      .insert(invitations)
      .values({
        workspaceId: data.workspaceId,
        email: data.email,
        role: data.role,
        token: hashInvitationToken(token),
        teamIds: data.teamIds,
        message: data.message ?? null,
        invitedById: data.invitedById,
        expiresAt: new Date(now.getTime() + data.ttlMs),
      })
      .returning();

    if (!row) throw errors.internal('invitation insert returned no row');
    return { invitation: toInvitationSummary(row), token };
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (isUniqueViolation(error)) {
      // The partial unique index only covers `status = 'pending'`, so this is
      // always a live invitation and never a stale, revoked one.
      throw errors.conflict(`${data.email} already has a pending invitation to this workspace.`, {
        email: data.email,
        workspaceId: data.workspaceId,
      });
    }
    throw error;
  }
}

export const acceptInvitationSchema = z.object({
  token: z.string().min(1),
  userId: z.uuid(),
  /** The accepting user's verified address. Must match the invited address. */
  email: emailAddress,
});

export type AcceptInvitationInput = z.input<typeof acceptInvitationSchema>;

/**
 * Redeem an invitation.
 *
 * Single-use is enforced by the `status = 'pending'` predicate on the UPDATE
 * rather than by a read-then-write: two concurrent redemptions of the same link
 * race on the same row, and exactly one of them gets a row back.
 */
export async function acceptInvitation(
  db: Database,
  input: AcceptInvitationInput,
  now: Date = new Date(),
): Promise<Member> {
  const parsed = acceptInvitationSchema.safeParse(input);
  if (!parsed.success) throw invalid('That invitation could not be accepted.', parsed.error);
  const data = parsed.data;

  const digest = hashInvitationToken(data.token);

  return db.transaction(async (tx) => {
    const [invitation] = await tx
      .select()
      .from(invitations)
      .where(eq(invitations.token, digest))
      .limit(1);

    // "Not found" also covers revoked-and-deleted. An invitation link is a
    // bearer credential; a wrong one gets no detail about why it is wrong.
    if (!invitation) throw errors.notFound('invitation');

    if (invitation.expiresAt.getTime() <= now.getTime()) {
      await tx
        .update(invitations)
        .set({ status: 'expired' })
        .where(and(eq(invitations.id, invitation.id), eq(invitations.status, 'pending')));
      throw errors.conflict('That invitation has expired. Ask for a new one.', {
        invitationId: invitation.id,
        reason: 'expired',
      });
    }

    if (invitation.email.toLowerCase() !== data.email) {
      throw errors.forbidden('accept this invitation — it was sent to a different address');
    }

    const [consumed] = await tx
      .update(invitations)
      .set({
        status: 'accepted',
        acceptedAt: now,
        acceptedByUserId: data.userId,
      })
      .where(and(eq(invitations.id, invitation.id), eq(invitations.status, 'pending')))
      .returning({ id: invitations.id });

    if (!consumed) {
      throw errors.conflict('That invitation has already been used.', {
        invitationId: invitation.id,
        reason: 'already_used',
      });
    }

    const [membership] = await tx
      .insert(members)
      .values({
        workspaceId: invitation.workspaceId,
        userId: data.userId,
        role: invitation.role,
        invitedById: invitation.invitedById,
        joinedAt: now,
      })
      // Re-accepting after a deactivation restores access rather than failing
      // on the (workspace_id, user_id) unique index.
      .onConflictDoUpdate({
        target: [members.workspaceId, members.userId],
        set: { role: invitation.role, deactivatedAt: null, joinedAt: now },
      })
      .returning();

    if (!membership) throw errors.internal('membership upsert returned no row');

    if (invitation.teamIds.length > 0) {
      await tx
        .insert(teamMembers)
        .values(
          invitation.teamIds.map((teamId) => ({
            workspaceId: invitation.workspaceId,
            teamId,
            userId: data.userId,
          })),
        )
        .onConflictDoNothing();
    }

    return membership;
  });
}

/** Cancel a pending invitation. Its token stops working immediately. */
export async function revokeInvitation(
  db: Database,
  input: { workspaceId: string; invitationId: string },
): Promise<InvitationSummary> {
  const [row] = await db
    .update(invitations)
    .set({ status: 'revoked' })
    .where(
      and(
        eq(invitations.id, input.invitationId),
        eq(invitations.workspaceId, input.workspaceId),
        eq(invitations.status, 'pending'),
      ),
    )
    .returning();

  if (!row) throw errors.notFound('pending invitation');
  return toInvitationSummary(row);
}

/* -------------------------------------------------------------------------- */
/*  Membership                                                                 */
/* -------------------------------------------------------------------------- */

interface ActiveMemberRow {
  id: string;
  userId: string;
  role: Role;
}

/**
 * Read the target membership and the workspace's owners under one lock.
 *
 * `FOR UPDATE` on the owner set is what makes the last-owner guard hold under
 * concurrency: two simultaneous "demote the other owner" calls serialize here,
 * so the second one sees the first one's result instead of both counting two.
 */
async function lockMembership(
  tx: Transaction,
  workspaceId: string,
  userId: string,
): Promise<{ member: ActiveMemberRow; owners: ActiveMemberRow[] }> {
  const owners = await tx
    .select({ id: members.id, userId: members.userId, role: members.role })
    .from(members)
    .where(
      and(
        eq(members.workspaceId, workspaceId),
        eq(members.role, 'owner'),
        isNull(members.deactivatedAt),
      ),
    )
    .for('update');

  const [member] = await tx
    .select({ id: members.id, userId: members.userId, role: members.role })
    .from(members)
    .where(
      and(
        eq(members.workspaceId, workspaceId),
        eq(members.userId, userId),
        isNull(members.deactivatedAt),
      ),
    )
    .limit(1);

  if (!member) throw errors.notFound('member');
  return { member, owners };
}

function isLastOwner(member: ActiveMemberRow, owners: ActiveMemberRow[]): boolean {
  if (member.role !== 'owner') return false;
  return owners.filter((owner) => owner.userId !== member.userId).length === 0;
}

export const changeMemberRoleSchema = z.object({
  workspaceId: z.uuid(),
  userId: z.uuid(),
  role: workspaceRole,
});

export type ChangeMemberRoleInput = z.input<typeof changeMemberRoleSchema>;

/**
 * Change a member's role.
 *
 * Refuses to demote the last owner. Setting the last owner's role *to* `owner`
 * is a no-op and allowed, so an idempotent caller does not get an error for
 * asking for the state that already holds.
 */
export async function changeMemberRole(
  db: Database,
  input: ChangeMemberRoleInput,
): Promise<Member> {
  const parsed = changeMemberRoleSchema.safeParse(input);
  if (!parsed.success) throw invalid('That role could not be changed.', parsed.error);
  const { workspaceId, userId, role } = parsed.data;

  return db.transaction(async (tx) => {
    const { member, owners } = await lockMembership(tx, workspaceId, userId);

    if (role !== 'owner' && isLastOwner(member, owners)) {
      throw lastOwnerError(workspaceId, userId);
    }

    const [updated] = await tx
      .update(members)
      .set({ role })
      .where(eq(members.id, member.id))
      .returning();

    if (!updated) throw errors.notFound('member');
    return updated;
  });
}

export const deactivateMemberSchema = z.object({
  workspaceId: z.uuid(),
  userId: z.uuid(),
});

export type DeactivateMemberInput = z.input<typeof deactivateMemberSchema>;

/**
 * Revoke a member's access.
 *
 * The row survives — it is what attributes their past work — but every
 * workspace-scoped procedure rejects them from this moment on. Refuses to
 * remove the last owner.
 */
export async function deactivateMember(
  db: Database,
  input: DeactivateMemberInput,
  now: Date = new Date(),
): Promise<Member> {
  const parsed = deactivateMemberSchema.safeParse(input);
  if (!parsed.success) throw invalid('That member could not be deactivated.', parsed.error);
  const { workspaceId, userId } = parsed.data;

  return db.transaction(async (tx) => {
    const { member, owners } = await lockMembership(tx, workspaceId, userId);

    if (isLastOwner(member, owners)) {
      throw lastOwnerError(workspaceId, userId);
    }

    const [updated] = await tx
      .update(members)
      .set({ deactivatedAt: now })
      .where(eq(members.id, member.id))
      .returning();

    if (!updated) throw errors.notFound('member');
    return updated;
  });
}
