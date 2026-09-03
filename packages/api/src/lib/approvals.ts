/**
 * Confirm-before-write: the half that runs inside the choke point.
 *
 * PROJECT.md §7 rule 3 says a mutation the agent proposes is previewed, the
 * user approves it, and only then does it run. What makes that a control rather
 * than a convention is *what* gets approved: not "the agent may write", but this
 * procedure, with these arguments, for this person, once.
 *
 * The protocol is three calls, and each one goes through the same procedure
 * layer as everything else:
 *
 *   1. `ai.propose`   the agent records what it intends to call. Pending.
 *   2. `ai.approve`   the person approves it. Human actors only — enforced in
 *                     the router, because an agent that could approve its own
 *                     proposal would make the whole mechanism decorative.
 *   3. the real call, carrying the approval id. `spendApproval` below checks
 *      the binding and marks it used, in that call's own transaction.
 *
 * There is no signed token. A signature would prove the server minted it, and
 * the server would mint one the instant an agent asked — so being refused once
 * would be enough for an agent to mint its own approval. The authority has to
 * be an act of the person, which is a row somebody wrote.
 */

import { createHash } from 'node:crypto';

import { type Transaction, aiApprovals, and, eq, isNotNull, isNull, sql } from '@sprintwire/db';
import { errors } from '@sprintwire/shared';

/**
 * How long an approval stays live.
 *
 * Short on purpose. An approval is a decision made while looking at a specific
 * diff, and a user who walked away from that screen has not decided anything.
 * Long enough to read a change and think about it; not long enough to be
 * sitting there tomorrow.
 */
export const APPROVAL_TTL_MS = 10 * 60 * 1000;

/**
 * JSON with object keys in a fixed order, so two spellings of the same
 * arguments hash the same.
 *
 * `undefined` properties are dropped rather than preserved. They have to be:
 * the proposal arrives as JSON, where `{ a: 1, b: undefined }` has already
 * become `{ a: 1 }`, while the real call may still carry the explicit
 * `undefined` from a client that spread an optional field. Treating those as
 * different arguments would refuse a call that is identical in every way that
 * reaches the database.
 *
 * Dates become ISO strings for the same reason — one side has been through the
 * wire and the other has not.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(normalise(value));
}

function normalise(value: unknown): unknown {
  if (value === null) return null;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(normalise);

  if (typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      const item = source[key];
      if (item === undefined) continue;
      out[key] = normalise(item);
    }
    return out;
  }

  return value;
}

/**
 * The binding between an approval and one exact call.
 *
 * Without it, approving "archive project A" yields a token that executes
 * "delete project B" — the user approved a mutation, and a mutation is what
 * ran. Hashing the arguments is what makes the approval about the change rather
 * than about the permission.
 */
export function fingerprintArgs(args: unknown): string {
  return createHash('sha256').update(canonicalJson(args)).digest('hex');
}

export interface SpendApprovalInput {
  db: Transaction;
  /** The approval id the caller presented. */
  token: string;
  workspaceId: string;
  /** The actor's user id — an approval is spendable only by the person it names. */
  userId: string;
  /** tRPC procedure path of the call being made right now. */
  path: string;
  /** Fingerprint of the arguments being sent right now. */
  fingerprint: string;
}

/**
 * Check that this approval authorises *this* call, and mark it used.
 *
 * Two statements rather than one. A single conditional UPDATE would be enough
 * to be correct, but it can only report "no", and the reason goes back to the
 * agent as retry feedback (§7 rule 1) — "that approval was for a different
 * change" and "that approval has already been used" call for opposite
 * responses, and an agent told only "refused" will guess.
 *
 * The UPDATE still carries `consumed_at is null`, so the diagnosis is advice
 * and the write is the authority: two calls racing the same approval both read
 * it as unspent, and exactly one updates a row.
 */
export async function spendApproval(input: SpendApprovalInput): Promise<void> {
  const { db, token, workspaceId, userId, path, fingerprint } = input;

  const [approval] = await db
    .select({
      id: aiApprovals.id,
      userId: aiApprovals.userId,
      procedurePath: aiApprovals.procedurePath,
      fingerprint: aiApprovals.fingerprint,
      approvedAt: aiApprovals.approvedAt,
      consumedAt: aiApprovals.consumedAt,
      expiresAt: aiApprovals.expiresAt,
    })
    .from(aiApprovals)
    .where(and(eq(aiApprovals.id, token), eq(aiApprovals.workspaceId, workspaceId)));

  // Deliberately the same message for "no such approval" and "someone else's".
  // The id is a bearer capability; telling a caller that one exists but is not
  // theirs is a probe result.
  if (!approval || approval.userId !== userId) {
    throw errors.confirmationRequired('That approval does not exist, or is not yours to use.', {
      reason: 'unknown',
    });
  }

  if (approval.procedurePath !== path) {
    throw errors.confirmationRequired(
      `That approval was for ${approval.procedurePath}, not ${path}. Propose this call and have it approved.`,
      { reason: 'wrong_procedure', approvedPath: approval.procedurePath, attemptedPath: path },
    );
  }

  if (approval.fingerprint !== fingerprint) {
    throw errors.confirmationRequired(
      'The arguments have changed since this was approved. Propose the new version and have it approved.',
      { reason: 'arguments_changed' },
    );
  }

  if (!approval.approvedAt) {
    throw errors.confirmationRequired('This change is waiting for approval.', {
      reason: 'pending',
      approvalId: approval.id,
    });
  }

  if (approval.consumedAt) {
    throw errors.confirmationRequired(
      'That approval has already been used. Each one authorises a single call.',
      { reason: 'already_used' },
    );
  }

  if (approval.expiresAt.getTime() <= Date.now()) {
    throw errors.confirmationRequired('That approval has expired. Propose the change again.', {
      reason: 'expired',
    });
  }

  const [spent] = await db
    .update(aiApprovals)
    .set({ consumedAt: new Date() })
    .where(
      and(
        eq(aiApprovals.id, token),
        eq(aiApprovals.workspaceId, workspaceId),
        eq(aiApprovals.userId, userId),
        eq(aiApprovals.procedurePath, path),
        eq(aiApprovals.fingerprint, fingerprint),
        isNotNull(aiApprovals.approvedAt),
        isNull(aiApprovals.consumedAt),
        sql`${aiApprovals.expiresAt} > now()`,
      ),
    )
    .returning({ id: aiApprovals.id });

  // Only reachable by losing the race described above, since every condition
  // here was just checked. Refusing is the right outcome: the other caller has
  // it, and this one asking again would be a second execution.
  if (!spent) {
    throw errors.confirmationRequired(
      'That approval has already been used. Each one authorises a single call.',
      { reason: 'already_used' },
    );
  }
}
