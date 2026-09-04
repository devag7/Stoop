import { and, automations, desc, eq, isNull } from '@sprintwire/db';
import { errors } from '@sprintwire/shared';
import { z } from 'zod';

import { router, workspaceProcedure } from '../trpc.js';

/**
 * Automation rules: when this happens, do that (PROJECT.md §11).
 *
 * The columns are `jsonb` and the schema file says so — the discriminated union
 * is validated here, which is the only place it can be. A rule with a trigger
 * nothing fires or an action nothing performs is a rule that silently never
 * runs, and silence is this feature's whole failure mode.
 *
 * No `ai` block. `automation:manage` is in `AGENT_DENIED`, for the reason the
 * permission table now states at length: an agent that could write here would
 * be choosing a trigger and an action that run later, with nobody watching.
 *
 * `run_as_user_id` is always the caller, as it is for scheduled agents. Actions
 * execute with that member's permissions and there is no service account.
 */

const uuid = z.string().uuid();

/**
 * Triggers this build actually fires.
 *
 * A deliberate subset of the ten the schema's type describes. `work_item.
 * due_soon` and `schedule` need the scheduler to evaluate them rather than the
 * event stream, and `cycle.*` and `intake.*` have no events to ride yet —
 * every one of those would be accepted here and never fire, which is worse
 * than being told no.
 */
const trigger = z.discriminatedUnion('type', [
  z.object({ type: z.literal('work_item.created') }),
  z.object({
    type: z.literal('work_item.updated'),
    /** Narrows to updates that touched one of these fields. */
    fields: z.array(z.string().min(1)).max(20).optional(),
  }),
  z.object({ type: z.literal('work_item.state_changed') }),
  z.object({ type: z.literal('work_item.assigned') }),
  z.object({ type: z.literal('work_item.commented') }),
]);

const condition = z.object({
  /** A path into the work item, e.g. `priority` or `state.name`. */
  field: z.string().trim().min(1).max(120),
  operator: z.enum(['eq', 'neq', 'in', 'not_in', 'contains', 'gt', 'lt', 'is_null', 'is_not_null']),
  value: z.unknown().optional(),
});

/**
 * Actions this build actually performs.
 *
 * `call_webhook` and `run_agent` are absent, and not by oversight. A webhook is
 * an outbound request to an address somebody typed, made from inside the
 * network the instance runs in — that is an SSRF surface and it needs its own
 * design, not a `fetch`. `run_agent` spends a workspace's model budget on a
 * trigger, and pairs badly with anything that can fire often. Both are worth
 * having; neither is worth having quickly.
 */
const action = z.discriminatedUnion('type', [
  z.object({ type: z.literal('set_state'), params: z.object({ stateId: uuid }) }),
  z.object({
    type: z.literal('set_priority'),
    params: z.object({ priority: z.enum(['none', 'low', 'medium', 'high', 'urgent']) }),
  }),
  z.object({ type: z.literal('assign'), params: z.object({ userIds: z.array(uuid).max(20) }) }),
  z.object({ type: z.literal('unassign'), params: z.object({}).default({}) }),
  z.object({ type: z.literal('add_label'), params: z.object({ labelIds: z.array(uuid).max(50) }) }),
  z.object({
    type: z.literal('remove_label'),
    params: z.object({ labelIds: z.array(uuid).max(50) }),
  }),
  z.object({ type: z.literal('set_cycle'), params: z.object({ cycleId: uuid.nullable() }) }),
  z.object({
    type: z.literal('post_message'),
    params: z.object({ channelId: uuid, body: z.string().trim().min(1).max(4000) }),
  }),
]);

const RULE_COLUMNS = {
  id: automations.id,
  name: automations.name,
  description: automations.description,
  isEnabled: automations.isEnabled,
  projectId: automations.projectId,
  trigger: automations.trigger,
  conditions: automations.conditions,
  actions: automations.actions,
  runAsUserId: automations.runAsUserId,
  lastRunAt: automations.lastRunAt,
  lastRunStatus: automations.lastRunStatus,
  lastRunError: automations.lastRunError,
  runCount: automations.runCount,
  createdAt: automations.createdAt,
} as const;

export const automationRouter = router({
  list: workspaceProcedure
    .meta({ permission: 'automation:manage' })
    .input(z.object({ workspaceId: uuid.optional(), projectId: uuid.optional() }))
    .query(async ({ ctx, input }) => {
      const where = [eq(automations.workspaceId, ctx.workspace.id), isNull(automations.deletedAt)];
      if (input.projectId) where.push(eq(automations.projectId, input.projectId));

      return ctx.db
        .select(RULE_COLUMNS)
        .from(automations)
        .where(and(...where))
        .orderBy(desc(automations.createdAt));
    }),

  create: workspaceProcedure
    .meta({ permission: 'automation:manage' })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        name: z.string().trim().min(1).max(120),
        description: z.string().trim().max(1000).optional(),
        /** `null` applies the rule to every project in the workspace. */
        projectId: uuid.nullish(),
        trigger,
        conditions: z.array(condition).max(20).default([]),
        actions: z.array(action).min(1).max(10),
        isEnabled: z.boolean().default(true),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const [created] = await ctx.db
        .insert(automations)
        .values({
          workspaceId: ctx.workspace.id,
          name: input.name,
          ...(input.description ? { description: input.description } : {}),
          ...(input.projectId ? { projectId: input.projectId } : {}),
          trigger: input.trigger,
          conditions: input.conditions,
          actions: input.actions,
          isEnabled: input.isEnabled,
          // Always the caller. See the note at the top: a rule that could name
          // somebody else would run with their permissions, on a schedule the
          // author chose.
          runAsUserId: ctx.actor.userId,
          createdById: ctx.actor.userId,
        })
        .returning(RULE_COLUMNS);

      if (!created) throw errors.internal('the automation insert returned no row');
      return created;
    }),

  update: workspaceProcedure
    .meta({ permission: 'automation:manage' })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        name: z.string().trim().min(1).max(120).optional(),
        description: z.string().trim().max(1000).nullable().optional(),
        trigger: trigger.optional(),
        conditions: z.array(condition).max(20).optional(),
        actions: z.array(action).min(1).max(10).optional(),
        isEnabled: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { id, workspaceId: _scope, ...changes } = input;

      const [updated] = await ctx.db
        .update(automations)
        .set(changes)
        .where(
          and(
            eq(automations.id, id),
            eq(automations.workspaceId, ctx.workspace.id),
            isNull(automations.deletedAt),
          ),
        )
        .returning(RULE_COLUMNS);

      if (!updated) throw errors.notFound('automation');
      return updated;
    }),

  remove: workspaceProcedure
    .meta({ permission: 'automation:manage' })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      const [removed] = await ctx.db
        .update(automations)
        // Disabled in the same statement as the soft delete, so the engine's
        // own query has one condition to get right rather than two.
        .set({ deletedAt: new Date(), isEnabled: false })
        .where(
          and(
            eq(automations.id, input.id),
            eq(automations.workspaceId, ctx.workspace.id),
            isNull(automations.deletedAt),
          ),
        )
        .returning({ id: automations.id });

      if (!removed) throw errors.notFound('automation');
      return removed;
    }),
});
