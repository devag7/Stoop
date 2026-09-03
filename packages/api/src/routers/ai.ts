import { aiApprovals, and, desc, eq, isNull, sql } from '@sprintwire/db';
import { errors } from '@sprintwire/shared';
import { z } from 'zod';

import { APPROVAL_TTL_MS, fingerprintArgs } from '../lib/approvals.js';
import { router, workspaceProcedure } from '../trpc.js';

/**
 * Confirm-before-write, as procedures (PROJECT.md §7 rule 3).
 *
 * These are not AI *tools* and none of them carries an `ai` block. They are the
 * protocol by which a tool call gets permission to happen, and exposing them to
 * the model would be handing it the key to its own lock: `approve` is the act
 * that grants authority, so a model able to call it could approve its own
 * proposals and the confirmation step would be theatre.
 *
 * The absence of an `ai` block is also what exempts `propose` from needing an
 * approval itself, which would not terminate. That exemption is a consequence
 * of what these procedures are rather than a special case in the choke point —
 * `requireApproval` gates procedures that declare themselves AI mutations, and
 * these declare nothing.
 */

const uuid = z.string().uuid();

/**
 * Arguments are accepted as an opaque object and stored as sent.
 *
 * Validating them here would mean knowing every procedure's input schema, and
 * that is exactly the duplication `.meta({ ai })` exists to avoid — the real
 * call runs the real Zod schema minutes later, and a proposal that would fail
 * it fails there, with the field errors the agent needs. What matters here is
 * only that what is approved is byte-for-byte what runs, and the fingerprint
 * carries that.
 */
const argsSchema = z.record(z.string(), z.unknown());

export const aiRouter = router({
  /**
   * Record what the agent intends to call, pending a person's approval.
   *
   * The path is not checked against the router. It could be — the registry in
   * Phase 4 stage 2 walks exactly that tree — but a proposal for a path that
   * does not exist is inert: nothing can ever spend it, because spending
   * requires a real call at that path to arrive. Refusing early would be a
   * better error message, not a stronger control, so it waits for the registry
   * rather than growing a second hand-maintained list of procedure names.
   */
  propose: workspaceProcedure
    .meta({ permission: 'ai:use' })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        /** tRPC procedure path, e.g. `workItem.remove`. */
        path: z.string().trim().min(1).max(200),
        args: argsSchema,
        risk: z.enum(['low', 'medium', 'destructive']),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const expiresAt = new Date(Date.now() + APPROVAL_TTL_MS);

      const [proposal] = await ctx.db
        .insert(aiApprovals)
        .values({
          workspaceId: ctx.workspace.id,
          // The agent acts for exactly one member, and this is the member whose
          // permissions the call will run under. Recording it here is what lets
          // `approve` refuse anybody else — an approval from a second member
          // would launder a permission the first one does not have.
          userId: ctx.actor.userId,
          procedurePath: input.path,
          fingerprint: fingerprintArgs(input.args),
          args: input.args,
          risk: input.risk,
          ...(ctx.actor.runId ? { runId: ctx.actor.runId } : {}),
          expiresAt,
        })
        .returning({ id: aiApprovals.id, expiresAt: aiApprovals.expiresAt });

      if (!proposal) throw errors.internal('the approval insert returned no row');

      return {
        approvalId: proposal.id,
        expiresAt: proposal.expiresAt,
        path: input.path,
        args: input.args,
        risk: input.risk,
      };
    }),

  /** Everything this caller has been asked to approve and has not yet answered. */
  pending: workspaceProcedure
    .meta({ permission: 'ai:use' })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        limit: z.number().int().min(1).max(50).default(20),
      }),
    )
    .query(async ({ ctx, input }) => {
      return ctx.db
        .select({
          id: aiApprovals.id,
          path: aiApprovals.procedurePath,
          args: aiApprovals.args,
          risk: aiApprovals.risk,
          runId: aiApprovals.runId,
          expiresAt: aiApprovals.expiresAt,
          createdAt: aiApprovals.createdAt,
        })
        .from(aiApprovals)
        .where(
          and(
            eq(aiApprovals.workspaceId, ctx.workspace.id),
            eq(aiApprovals.userId, ctx.actor.userId),
            isNull(aiApprovals.approvedAt),
            isNull(aiApprovals.consumedAt),
            sql`${aiApprovals.expiresAt} > now()`,
          ),
        )
        .orderBy(desc(aiApprovals.createdAt))
        .limit(input.limit);
    }),

  /**
   * Approve a proposal. The act that turns a record into an authority.
   *
   * Human actors only, and this is the load-bearing line of the whole
   * mechanism. `agentCan` narrows what an agent may do, but nothing in the
   * permission table distinguishes "approve a change" from any other use of
   * `ai:use` — so the check is here, on the actor kind, where it cannot be
   * widened by giving somebody a bigger role.
   */
  approve: workspaceProcedure
    .meta({ permission: 'ai:use' })
    .input(z.object({ workspaceId: uuid.optional(), approvalId: uuid }))
    .mutation(async ({ ctx, input }) => {
      if (ctx.actor.kind !== 'human') {
        throw errors.forbidden('approve a change on your own behalf');
      }

      const [approved] = await ctx.db
        .update(aiApprovals)
        .set({ approvedAt: new Date(), approvedById: ctx.actor.userId })
        .where(
          and(
            eq(aiApprovals.id, input.approvalId),
            eq(aiApprovals.workspaceId, ctx.workspace.id),
            // Only the person the agent is acting for. See `propose`.
            eq(aiApprovals.userId, ctx.actor.userId),
            // Approving twice is not an error worth raising, but it must not
            // move `approved_at` forward on something already spent.
            isNull(aiApprovals.approvedAt),
            isNull(aiApprovals.consumedAt),
            sql`${aiApprovals.expiresAt} > now()`,
          ),
        )
        .returning({ id: aiApprovals.id, path: aiApprovals.procedurePath });

      // Same message for absent, expired, spent and somebody else's: the id is
      // a bearer capability and the difference is a probe result.
      if (!approved) {
        throw errors.notFound('pending approval');
      }

      return approved;
    }),

  /**
   * Decline a proposal.
   *
   * Recorded rather than deleted. A rejection is the most interesting row in
   * this table — it is the case where confirm-before-write actually stopped
   * something — and `ai_audit_log.approved` was designed around reading them
   * back. Expiring it immediately is what makes it unusable; the row stays.
   */
  reject: workspaceProcedure
    .meta({ permission: 'ai:use' })
    .input(z.object({ workspaceId: uuid.optional(), approvalId: uuid }))
    .mutation(async ({ ctx, input }) => {
      if (ctx.actor.kind !== 'human') {
        throw errors.forbidden('decline a change on your own behalf');
      }

      const [rejected] = await ctx.db
        .update(aiApprovals)
        .set({ expiresAt: new Date() })
        .where(
          and(
            eq(aiApprovals.id, input.approvalId),
            eq(aiApprovals.workspaceId, ctx.workspace.id),
            eq(aiApprovals.userId, ctx.actor.userId),
            isNull(aiApprovals.approvedAt),
            isNull(aiApprovals.consumedAt),
          ),
        )
        .returning({ id: aiApprovals.id });

      if (!rejected) throw errors.notFound('pending approval');

      return rejected;
    }),
});
