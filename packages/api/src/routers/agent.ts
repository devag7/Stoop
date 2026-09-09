import { agents, and, desc, eq, isNull } from '@sprintwire/db';
import { errors } from '@sprintwire/shared';
import { z } from 'zod';

import { router, workspaceProcedure } from '../trpc.js';

/**
 * Scheduled agents (PROJECT.md §7).
 *
 * A fixed prompt, a cron expression, a tool allowlist and somewhere to deliver
 * the result — *"every Monday at nine, review the active cycle, flag what is at
 * risk, post it to #standup"*.
 *
 * None of these carries an `ai` block, and unlike the other such routers this
 * one is load-bearing rather than incidental. `ai:manage_agents` was added to
 * `AGENT_DENIED` in this phase precisely because of what this table is: an
 * agent that could write here could give itself a prompt of its choosing,
 * running as the admin it acts for, with its own destructive tools in
 * `auto_approve_tools`. One approved call becomes a standing, unattended
 * version of itself, and confirm-before-write is bypassed rather than broken.
 *
 * `run_as_user_id` is always the caller. There is no service account and no way
 * to name someone else, so an agent cannot exceed the permissions of the person
 * who created it — which is what makes "the AI cannot reach data you cannot
 * reach" survive the schedule.
 */

const uuid = z.string().uuid();

/**
 * A five-field cron expression.
 *
 * Shape-checked here and parsed for real by the scheduler, which owns the
 * timezone arithmetic. Rejecting a malformed expression at creation matters
 * more than the check being complete: an agent that silently never runs is the
 * worst outcome, because nothing reports it.
 */
const cron = z
  .string()
  .trim()
  .regex(/^(\S+\s+){4}\S+$/, 'A cron expression has five fields, e.g. "0 9 * * 1".');

const deliveryTarget = z.enum([
  'none',
  'channel',
  'direct_message',
  'work_item_comment',
  'document',
  'email',
  'webhook',
]);

const AGENT_COLUMNS = {
  id: agents.id,
  name: agents.name,
  description: agents.description,
  isEnabled: agents.isEnabled,
  cronExpression: agents.cronExpression,
  timezone: agents.timezone,
  prompt: agents.prompt,
  provider: agents.provider,
  model: agents.model,
  maxSteps: agents.maxSteps,
  toolAllowlist: agents.toolAllowlist,
  autoApproveTools: agents.autoApproveTools,
  deliveryTarget: agents.deliveryTarget,
  deliveryChannelId: agents.deliveryChannelId,
  projectId: agents.projectId,
  runAsUserId: agents.runAsUserId,
  lastRunAt: agents.lastRunAt,
  lastRunStatus: agents.lastRunStatus,
  lastRunError: agents.lastRunError,
  nextRunAt: agents.nextRunAt,
  runCount: agents.runCount,
  createdAt: agents.createdAt,
} as const;

export const agentRouter = router({
  list: workspaceProcedure
    .meta({ permission: 'ai:manage_agents' })
    .input(z.object({ workspaceId: uuid.optional() }))
    .query(async ({ ctx }) =>
      ctx.db
        .select(AGENT_COLUMNS)
        .from(agents)
        .where(and(eq(agents.workspaceId, ctx.workspace.id), isNull(agents.deletedAt)))
        .orderBy(desc(agents.createdAt)),
    ),

  create: workspaceProcedure
    .meta({ permission: 'ai:manage_agents' })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        name: z.string().trim().min(1).max(120),
        description: z.string().trim().max(1000).optional(),
        cronExpression: cron,
        timezone: z.string().trim().min(1).max(64).default('UTC'),
        prompt: z.string().trim().min(1).max(20_000),
        provider: z
          .enum(['anthropic', 'openai', 'google', 'openrouter', 'ollama', 'azure_openai'])
          .optional(),
        model: z.string().trim().max(200).optional(),
        maxSteps: z.number().int().min(1).max(30).default(12),
        /**
         * Procedure paths this agent may call. Intersected at run time with the
         * run-as user's own permissions, so widening this never widens anything.
         */
        toolAllowlist: z.array(z.string().min(1)).max(200).default([]),
        /**
         * Mutations that could run without a person — **stored, and honoured
         * by nothing**.
         *
         * This said the scheduler honours the list except for tools marked
         * `risk: 'destructive'`. It does not honour any of it, on purpose, and
         * says why at the top of `apps/server/src/ai/scheduler.ts`: naming a
         * tool in a column once is not an act of approval by a person, and
         * treating it as one is the thing confirm-before-write exists to stop.
         * Every mutation a scheduled agent proposes waits for a human, and the
         * run reports what is waiting.
         *
         * Kept because the column is the shape the eventual mechanism needs.
         * Not offered in the UI, because a control that does nothing is worse
         * than an absent one.
         */
        autoApproveTools: z.array(z.string().min(1)).max(200).default([]),
        deliveryTarget: deliveryTarget.default('none'),
        deliveryChannelId: uuid.optional(),
        projectId: uuid.optional(),
        isEnabled: z.boolean().default(true),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (input.deliveryTarget === 'channel' && !input.deliveryChannelId) {
        throw errors.invalid('Choose a channel to post the result to.', {
          field: 'deliveryChannelId',
        });
      }

      const [created] = await ctx.db
        .insert(agents)
        .values({
          workspaceId: ctx.workspace.id,
          name: input.name,
          ...(input.description ? { description: input.description } : {}),
          cronExpression: input.cronExpression,
          timezone: input.timezone,
          prompt: input.prompt,
          ...(input.provider ? { provider: input.provider } : {}),
          ...(input.model ? { model: input.model } : {}),
          maxSteps: input.maxSteps,
          toolAllowlist: input.toolAllowlist,
          autoApproveTools: input.autoApproveTools,
          deliveryTarget: input.deliveryTarget,
          ...(input.deliveryChannelId ? { deliveryChannelId: input.deliveryChannelId } : {}),
          ...(input.projectId ? { projectId: input.projectId } : {}),
          isEnabled: input.isEnabled,
          // Always the caller. There is no service account, so an agent can
          // never exceed the permissions of whoever created it.
          runAsUserId: ctx.actor.userId,
          createdById: ctx.actor.userId,
          // Due immediately, so the scheduler computes the first real
          // occurrence on its next pass rather than this procedure duplicating
          // the timezone arithmetic.
          nextRunAt: new Date(),
        })
        .returning(AGENT_COLUMNS);

      if (!created) throw errors.internal('the agent insert returned no row');
      return created;
    }),

  update: workspaceProcedure
    .meta({ permission: 'ai:manage_agents' })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        name: z.string().trim().min(1).max(120).optional(),
        description: z.string().trim().max(1000).nullable().optional(),
        cronExpression: cron.optional(),
        timezone: z.string().trim().min(1).max(64).optional(),
        prompt: z.string().trim().min(1).max(20_000).optional(),
        maxSteps: z.number().int().min(1).max(30).optional(),
        toolAllowlist: z.array(z.string().min(1)).max(200).optional(),
        autoApproveTools: z.array(z.string().min(1)).max(200).optional(),
        isEnabled: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { id, workspaceId: _scope, ...changes } = input;
      const set: Record<string, unknown> = { ...changes };

      // A changed schedule has to take effect, and the scheduler only reads
      // `next_run_at`. Leaving it alone would keep the old cadence until the
      // next run, which reads as the edit having been ignored.
      if (changes.cronExpression || changes.timezone) set.nextRunAt = new Date();

      const [updated] = await ctx.db
        .update(agents)
        .set(set)
        .where(
          and(
            eq(agents.id, id),
            eq(agents.workspaceId, ctx.workspace.id),
            isNull(agents.deletedAt),
          ),
        )
        .returning(AGENT_COLUMNS);

      if (!updated) throw errors.notFound('agent');
      return updated;
    }),

  /** Run on the next pass, whatever the schedule says. */
  runNow: workspaceProcedure
    .meta({ permission: 'ai:manage_agents' })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      const [queued] = await ctx.db
        .update(agents)
        .set({ nextRunAt: new Date() })
        .where(
          and(
            eq(agents.id, input.id),
            eq(agents.workspaceId, ctx.workspace.id),
            isNull(agents.deletedAt),
          ),
        )
        .returning({ id: agents.id, nextRunAt: agents.nextRunAt });

      if (!queued) throw errors.notFound('agent');
      return queued;
    }),

  remove: workspaceProcedure
    .meta({ permission: 'ai:manage_agents' })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      const [removed] = await ctx.db
        .update(agents)
        // Soft, and disabled in the same statement: `deleted_at` alone would
        // leave a row the scheduler's own query still has to know to skip, and
        // one of the two conditions is easier to forget than both.
        .set({ deletedAt: new Date(), isEnabled: false, nextRunAt: null })
        .where(
          and(
            eq(agents.id, input.id),
            eq(agents.workspaceId, ctx.workspace.id),
            isNull(agents.deletedAt),
          ),
        )
        .returning({ id: agents.id });

      if (!removed) throw errors.notFound('agent');
      return removed;
    }),
});
