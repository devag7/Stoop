import { and, asc, desc, eq, goalTargets, goals, inArray, isNull } from '@sprintwire/db';
import { errors } from '@sprintwire/shared';
import { z } from 'zod';

import type { WorkspaceContext } from '../context.js';
import { router, workspaceProcedure } from '../trpc.js';

/**
 * Goals and the measures under them — OKRs, if that is the vocabulary you use.
 *
 * `goals` and `goal_targets` have been in the schema since migration 0001 with
 * nothing able to write a row.
 *
 * ## Progress is derived, not typed in
 *
 * A goal's `progress` is the mean of its targets' completion, recomputed
 * whenever a target moves. A goal whose progress is a number somebody types is
 * a goal that is 80% complete for a quarter — the whole reason to attach
 * measures to an objective is that the objective then cannot lie about itself.
 *
 * The one number a person does set is a target's `current_value`, because that
 * is a fact about the world ("we are at 4,200 signups") rather than an opinion
 * about progress.
 *
 * A `boolean` target is 0 or 1 and nothing between, which is what makes
 * "shipped / not shipped" usable alongside a number without a separate code
 * path for it.
 */

const uuid = z.string().uuid();

const status = z.enum(['draft', 'on_track', 'at_risk', 'off_track', 'completed', 'cancelled']);
const targetKind = z.enum(['number', 'percentage', 'currency', 'boolean', 'work_item_count']);

const GOAL_COLUMNS = {
  id: goals.id,
  parentGoalId: goals.parentGoalId,
  name: goals.name,
  description: goals.description,
  ownerId: goals.ownerId,
  teamId: goals.teamId,
  projectId: goals.projectId,
  status: goals.status,
  progress: goals.progress,
  startDate: goals.startDate,
  endDate: goals.endDate,
  closedAt: goals.closedAt,
  createdAt: goals.createdAt,
} as const;

const TARGET_COLUMNS = {
  id: goalTargets.id,
  goalId: goalTargets.goalId,
  name: goalTargets.name,
  kind: goalTargets.kind,
  unit: goalTargets.unit,
  startValue: goalTargets.startValue,
  targetValue: goalTargets.targetValue,
  currentValue: goalTargets.currentValue,
  sourceProjectId: goalTargets.sourceProjectId,
  sourceCycleId: goalTargets.sourceCycleId,
} as const;

/**
 * How far one target has come, between 0 and 1.
 *
 * Measured from `start_value` rather than from zero: a target that goes from
 * 4,000 to 5,000 is 0% done at 4,000, not 80%. Getting that wrong makes every
 * goal look nearly finished the day it is created, which is the failure that
 * makes people stop reading the number.
 *
 * A target that moves *downwards* — reduce crash rate from 5% to 1% — works
 * without a direction flag, because the span is signed and the progress along
 * it is not.
 */
export function targetProgress(target: {
  kind: string;
  startValue: number;
  targetValue: number;
  currentValue: number;
}): number {
  if (target.kind === 'boolean') return target.currentValue >= 1 ? 1 : 0;

  const span = target.targetValue - target.startValue;
  // Start and target equal: there is no distance to cover, so it is either
  // done or meaningless. Treating it as done beats dividing by zero.
  if (span === 0) return 1;

  const travelled = (target.currentValue - target.startValue) / span;
  return Math.min(1, Math.max(0, travelled));
}

/** The mean of the targets, or zero when a goal has none yet. */
export function goalProgress(targets: Parameters<typeof targetProgress>[0][]): number {
  if (targets.length === 0) return 0;
  const total = targets.reduce((sum, target) => sum + targetProgress(target), 0);
  return Number((total / targets.length).toFixed(4));
}

export const goalRouter = router({
  list: workspaceProcedure
    .meta({
      permission: 'workspace:read',
      ai: {
        expose: true,
        description:
          'List goals with their measured progress. Use this to answer what a team is trying to achieve this quarter and how far along it is; progress is derived from the targets underneath, not typed in.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        status: status.optional(),
        projectId: uuid.optional(),
        teamId: uuid.optional(),
        limit: z.number().int().min(1).max(200).default(100),
      }),
    )
    .query(async ({ ctx, input }) => {
      const where = [eq(goals.workspaceId, ctx.workspace.id), isNull(goals.deletedAt)];
      if (input.status) where.push(eq(goals.status, input.status));
      if (input.projectId) where.push(eq(goals.projectId, input.projectId));
      if (input.teamId) where.push(eq(goals.teamId, input.teamId));

      const rows = await ctx.db
        .select(GOAL_COLUMNS)
        .from(goals)
        .where(and(...where))
        .orderBy(desc(goals.endDate), asc(goals.name))
        .limit(input.limit);

      if (rows.length === 0) return { goals: [] };

      // One query for every goal's targets rather than one per goal.
      const targets = await ctx.db
        .select(TARGET_COLUMNS)
        .from(goalTargets)
        .where(
          and(
            eq(goalTargets.workspaceId, ctx.workspace.id),
            inArray(
              goalTargets.goalId,
              rows.map((goal) => goal.id),
            ),
          ),
        );

      const byGoal = new Map<string, (typeof targets)[number][]>();
      for (const target of targets) {
        byGoal.set(target.goalId, [...(byGoal.get(target.goalId) ?? []), target]);
      }

      return {
        goals: rows.map((goal) => {
          const own = byGoal.get(goal.id) ?? [];
          return {
            ...goal,
            targets: own,
            // The stored column is what the last write left behind; this is
            // what the targets say right now. They agree unless a target moved
            // outside this router, and the live number is the honest one.
            progress: goalProgress(own),
          };
        }),
      };
    }),

  create: workspaceProcedure
    .meta({
      permission: 'goal:manage',
      ai: {
        expose: true,
        description:
          'Create a goal. Add targets to it afterwards — a goal with no measures has no progress, and its status is then somebody’s opinion rather than a reading.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        name: z.string().trim().min(1).max(200),
        description: z.string().trim().max(4000).optional(),
        parentGoalId: uuid.optional(),
        ownerId: uuid.optional(),
        teamId: uuid.optional(),
        projectId: uuid.optional(),
        status: status.default('draft'),
        startDate: z.string().date().optional(),
        endDate: z.string().date().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const [created] = await ctx.db
        .insert(goals)
        .values({
          workspaceId: ctx.workspace.id,
          name: input.name,
          ...(input.description ? { description: input.description } : {}),
          ...(input.parentGoalId ? { parentGoalId: input.parentGoalId } : {}),
          // Defaults to the caller rather than to nobody: an objective without
          // an owner is one nobody reports on.
          ownerId: input.ownerId ?? ctx.actor.userId,
          ...(input.teamId ? { teamId: input.teamId } : {}),
          ...(input.projectId ? { projectId: input.projectId } : {}),
          status: input.status,
          ...(input.startDate ? { startDate: input.startDate } : {}),
          ...(input.endDate ? { endDate: input.endDate } : {}),
          createdById: ctx.actor.userId,
        })
        .returning(GOAL_COLUMNS);

      if (!created) throw errors.internal('the goal insert returned no row');
      return created;
    }),

  update: workspaceProcedure
    .meta({ permission: 'goal:manage' })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        name: z.string().trim().min(1).max(200).optional(),
        description: z.string().trim().max(4000).nullable().optional(),
        ownerId: uuid.nullable().optional(),
        teamId: uuid.nullable().optional(),
        status: status.optional(),
        startDate: z.string().date().nullable().optional(),
        endDate: z.string().date().nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { id, workspaceId: _scope, ...changes } = input;
      const set: Record<string, unknown> = Object.fromEntries(
        Object.entries(changes).filter(([, value]) => value !== undefined),
      );
      if (Object.keys(set).length === 0) throw errors.invalid('Name something to change.');

      // Closing a goal stamps when. Without it "completed" is a state with no
      // date, and the first question anybody asks of a finished objective is
      // when it finished.
      if (input.status === 'completed' || input.status === 'cancelled') set.closedAt = new Date();
      else if (input.status) set.closedAt = null;

      const [updated] = await ctx.db
        .update(goals)
        .set(set)
        .where(
          and(eq(goals.id, id), eq(goals.workspaceId, ctx.workspace.id), isNull(goals.deletedAt)),
        )
        .returning(GOAL_COLUMNS);

      if (!updated) throw errors.notFound('goal');
      return updated;
    }),

  addTarget: workspaceProcedure
    .meta({
      permission: 'goal:manage',
      ai: {
        expose: true,
        description:
          'Add a measurable target to a goal — a number, a percentage, an amount, or a yes/no. Progress is measured from the start value, so a target that goes from 4,000 to 5,000 reads 0% at 4,000 rather than 80%.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        goalId: uuid,
        name: z.string().trim().min(1).max(200),
        kind: targetKind.default('number'),
        unit: z.string().trim().max(32).optional(),
        startValue: z.number().default(0),
        targetValue: z.number(),
        currentValue: z.number().optional(),
        sourceProjectId: uuid.optional(),
        sourceCycleId: uuid.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertGoal(ctx, input.goalId);

      const [created] = await ctx.db
        .insert(goalTargets)
        .values({
          workspaceId: ctx.workspace.id,
          goalId: input.goalId,
          name: input.name,
          kind: input.kind,
          ...(input.unit ? { unit: input.unit } : {}),
          startValue: input.startValue,
          targetValue: input.targetValue,
          // Starts where the measure starts, not at zero — otherwise a target
          // from 4,000 to 5,000 reads as already behind before anyone has done
          // anything.
          currentValue: input.currentValue ?? input.startValue,
          ...(input.sourceProjectId ? { sourceProjectId: input.sourceProjectId } : {}),
          ...(input.sourceCycleId ? { sourceCycleId: input.sourceCycleId } : {}),
        })
        .returning(TARGET_COLUMNS);

      if (!created) throw errors.internal('the goal target insert returned no row');

      await recomputeProgress(ctx, input.goalId);
      return created;
    }),

  /** Move a measure. The one number a person legitimately sets. */
  setTargetValue: workspaceProcedure
    .meta({
      permission: 'goal:manage',
      ai: {
        expose: true,
        description:
          'Record where a goal’s target currently stands. This is the only progress number a person sets; the goal’s own progress is recomputed from its targets.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), targetId: uuid, currentValue: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const [updated] = await ctx.db
        .update(goalTargets)
        .set({ currentValue: input.currentValue })
        .where(
          and(eq(goalTargets.id, input.targetId), eq(goalTargets.workspaceId, ctx.workspace.id)),
        )
        .returning(TARGET_COLUMNS);

      if (!updated) throw errors.notFound('goal target');

      await recomputeProgress(ctx, updated.goalId);
      return updated;
    }),

  removeTarget: workspaceProcedure
    .meta({ permission: 'goal:manage' })
    .input(z.object({ workspaceId: uuid.optional(), targetId: uuid }))
    .mutation(async ({ ctx, input }) => {
      const [removed] = await ctx.db
        .delete(goalTargets)
        .where(
          and(eq(goalTargets.id, input.targetId), eq(goalTargets.workspaceId, ctx.workspace.id)),
        )
        .returning({ id: goalTargets.id, goalId: goalTargets.goalId });

      if (!removed) throw errors.notFound('goal target');

      // The goal's progress is the mean of what is left, so removing a target
      // moves it. Leaving the old number would make deleting a lagging measure
      // a way to improve a goal without doing anything.
      await recomputeProgress(ctx, removed.goalId);
      return removed;
    }),

  remove: workspaceProcedure
    .meta({ permission: 'goal:manage' })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      const [removed] = await ctx.db
        .update(goals)
        .set({ deletedAt: new Date() })
        .where(
          and(
            eq(goals.id, input.id),
            eq(goals.workspaceId, ctx.workspace.id),
            isNull(goals.deletedAt),
          ),
        )
        .returning({ id: goals.id });

      if (!removed) throw errors.notFound('goal');
      return removed;
    }),
});

/** The goal exists in this workspace. Tenancy is never inferred from an id. */
async function assertGoal(ctx: WorkspaceContext, goalId: string): Promise<void> {
  const [goal] = await ctx.db
    .select({ id: goals.id })
    .from(goals)
    .where(
      and(eq(goals.id, goalId), eq(goals.workspaceId, ctx.workspace.id), isNull(goals.deletedAt)),
    )
    .limit(1);

  if (!goal) throw errors.notFound('goal');
}

/**
 * Recompute a goal's progress from its targets.
 *
 * Called after every write that could move it. The alternative — computing it
 * only on read — leaves the stored column permanently wrong, and something
 * eventually reads the column instead of calling this router.
 */
async function recomputeProgress(ctx: WorkspaceContext, goalId: string): Promise<void> {
  const targets = await ctx.db
    .select({
      kind: goalTargets.kind,
      startValue: goalTargets.startValue,
      targetValue: goalTargets.targetValue,
      currentValue: goalTargets.currentValue,
    })
    .from(goalTargets)
    .where(and(eq(goalTargets.workspaceId, ctx.workspace.id), eq(goalTargets.goalId, goalId)));

  await ctx.db
    .update(goals)
    .set({ progress: goalProgress(targets) })
    .where(and(eq(goals.id, goalId), eq(goals.workspaceId, ctx.workspace.id)));
}
