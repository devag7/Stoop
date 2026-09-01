import {
  type SQL,
  type Transaction,
  and,
  asc,
  count,
  desc,
  eq,
  estimatePoints,
  estimates,
  inArray,
  isNull,
  projects,
  workItems,
} from '@sprintwire/db';
import { errors } from '@sprintwire/shared';
import { z } from 'zod';
import { ORDER_STEP, append, positionForIndex, rebalance } from '../lib/ordering.js';
import { router, workspaceProcedure } from '../trpc.js';

/**
 * Estimates — the scale a project sizes work with.
 *
 * An estimate is a named scale (`estimates`) plus the values on it
 * (`estimate_points`). A scale with no points cannot be picked from, so `create`
 * seeds one and the point procedures below are part of the same surface rather
 * than a separate router.
 *
 * Two invariants are enforced here rather than in the schema:
 *
 * 1. At most one estimate per project is active. Postgres cannot express
 *    "at most one row where is_active" without a partial unique index that
 *    would fail the *second* write instead of swapping, so activation clears
 *    the previous holder inside the same transaction.
 * 2. A point that work items reference cannot be deleted. `estimate_point_id`
 *    is `ON DELETE SET NULL`, so the alternative to this check is not an error
 *    but silent data loss: every affected item's estimate would quietly become
 *    empty and nobody would know which ones changed.
 */

const uuid = z.string().uuid();
const estimateType = z.enum(['points', 'time', 'categories']);
const scaleName = z.enum(['fibonacci', 'linear', 'tshirt', 'hours']);

type EstimateType = z.infer<typeof estimateType>;
type ScaleName = z.infer<typeof scaleName>;

interface SeedPoint {
  value: string;
  weight: number;
}

/**
 * Presets used when the caller does not supply points of their own.
 *
 * `weight` is the number velocity math uses — story points for the point
 * scales, hours for `time`, and a fibonacci-ish ramp for t-shirt sizes so that
 * a burndown over categories is still monotonic.
 */
const SCALES: Record<ScaleName, { type: EstimateType; points: SeedPoint[] }> = {
  fibonacci: {
    type: 'points',
    points: [1, 2, 3, 5, 8, 13, 21].map((n) => ({ value: String(n), weight: n })),
  },
  linear: {
    type: 'points',
    points: Array.from({ length: 10 }, (_, i) => ({ value: String(i + 1), weight: i + 1 })),
  },
  tshirt: {
    type: 'categories',
    points: [
      { value: 'XS', weight: 1 },
      { value: 'S', weight: 2 },
      { value: 'M', weight: 3 },
      { value: 'L', weight: 5 },
      { value: 'XL', weight: 8 },
    ],
  },
  hours: {
    type: 'time',
    points: [1, 2, 4, 8, 16, 24, 40].map((n) => ({ value: `${n}h`, weight: n })),
  },
};

/** The scale each stored `type` implies when the caller names neither. */
const DEFAULT_SCALE: Record<EstimateType, ScaleName> = {
  points: 'fibonacci',
  categories: 'tshirt',
  time: 'hours',
};

export const estimateRouter = router({
  list: workspaceProcedure
    .meta({
      permission: 'project:read',
      ai: {
        expose: true,
        description:
          'List a project’s estimate scales with their points. Call this to turn a size the user said ("make it a 5", "size it as large") into the estimatePointId that workItem.update needs, and to find which scale is currently active.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        projectId: uuid,
        /** Only the scale the project is currently estimating with. */
        activeOnly: z.boolean().default(false),
      }),
    )
    .query(async ({ ctx, input }) => {
      const where: SQL[] = [
        eq(estimates.workspaceId, ctx.workspace.id),
        eq(estimates.projectId, input.projectId),
      ];

      if (input.activeOnly) where.push(eq(estimates.isActive, true));

      // One round trip: drizzle assembles the points server-side, which is what
      // makes this usable as a single AI tool call.
      const rows = await ctx.db.query.estimates.findMany({
        where: and(...where),
        orderBy: [desc(estimates.isActive), asc(estimates.name)],
        with: { points: { orderBy: [asc(estimatePoints.position), asc(estimatePoints.key)] } },
      });

      return { estimates: rows };
    }),

  byId: workspaceProcedure
    .meta({
      permission: 'project:read',
      ai: {
        expose: true,
        description: 'Fetch one estimate scale in full, including every point on it in order.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .query(async ({ ctx, input }) => {
      const estimate = await ctx.db.query.estimates.findFirst({
        where: and(eq(estimates.id, input.id), eq(estimates.workspaceId, ctx.workspace.id)),
        with: { points: { orderBy: [asc(estimatePoints.position), asc(estimatePoints.key)] } },
      });

      if (!estimate) throw errors.notFound('estimate');
      return estimate;
    }),

  create: workspaceProcedure
    .meta({
      permission: 'project:manage_settings',
      ai: {
        expose: true,
        description:
          'Create an estimate scale for a project and seed its points. Pass `scale` for a known ramp (fibonacci, linear, tshirt, hours) or `points` to spell the values out. A scale with no points cannot be estimated with, so one of those defaults is always applied.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        projectId: uuid,
        name: z.string().trim().min(1).max(120),
        description: z.string().max(2000).optional(),
        type: estimateType.default('points'),
        /** Named preset to seed from. Defaults to the one `type` implies. */
        scale: scaleName.optional(),
        /** Spell the points out. Wins over `scale`; pass `[]` for an empty scale. */
        points: z
          .array(
            z.object({
              value: z.string().trim().min(1).max(60),
              weight: z.number().finite().min(0).optional(),
            }),
          )
          .max(50)
          .optional(),
        isActive: z.boolean().default(false),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      // An explicit `scale` also settles the stored `type`, so "fibonacci" alone
      // is enough and cannot be paired with a contradictory type by accident.
      const type = input.scale ? SCALES[input.scale].type : input.type;
      const seeded: SeedPoint[] =
        input.points?.map((p, i) => ({ value: p.value, weight: p.weight ?? i + 1 })) ??
        SCALES[input.scale ?? DEFAULT_SCALE[type]].points;

      return ctx.db.transaction(async (tx) => {
        const projectRows = await tx
          .select({ id: projects.id })
          .from(projects)
          .where(
            and(
              eq(projects.id, input.projectId),
              eq(projects.workspaceId, workspaceId),
              isNull(projects.deletedAt),
            ),
          )
          .limit(1);

        if (!projectRows[0]) throw errors.notFound('project');

        const clash = await tx
          .select({ id: estimates.id })
          .from(estimates)
          .where(and(eq(estimates.projectId, input.projectId), eq(estimates.name, input.name)))
          .limit(1);

        if (clash[0]) {
          throw errors.conflict(`This project already has an estimate called "${input.name}".`, {
            name: input.name,
            estimateId: clash[0].id,
          });
        }

        if (input.isActive) await deactivateAll(tx, input.projectId);

        const inserted = await tx
          .insert(estimates)
          .values({
            workspaceId,
            projectId: input.projectId,
            name: input.name,
            description: input.description,
            type,
            isActive: input.isActive,
          })
          .returning({ id: estimates.id, name: estimates.name });

        const created = inserted[0];
        if (!created) throw errors.internal('estimate insert returned no row');

        if (seeded.length) {
          const spread = rebalance(seeded.length);
          await tx.insert(estimatePoints).values(
            seeded.map((point, i) => ({
              workspaceId,
              estimateId: created.id,
              key: i + 1,
              value: point.value,
              weight: point.weight,
              position: spread[i] ?? (i + 1) * ORDER_STEP,
            })),
          );
        }

        return { id: created.id, name: created.name, type, pointCount: seeded.length };
      });
    }),

  update: workspaceProcedure
    .meta({
      permission: 'project:manage_settings',
      ai: {
        expose: true,
        description:
          'Rename an estimate scale or change its description or type. Does not touch its points — use estimate.updatePoint for those, and estimate.activate to change which scale the project uses.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        name: z.string().trim().min(1).max(120).optional(),
        description: z.string().max(2000).nullable().optional(),
        type: estimateType.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      return ctx.db.transaction(async (tx) => {
        const found = await tx
          .select({ id: estimates.id, projectId: estimates.projectId })
          .from(estimates)
          .where(and(eq(estimates.id, input.id), eq(estimates.workspaceId, workspaceId)))
          .limit(1);

        const estimate = found[0];
        if (!estimate) throw errors.notFound('estimate');

        if (input.name) {
          const clash = await tx
            .select({ id: estimates.id })
            .from(estimates)
            .where(and(eq(estimates.projectId, estimate.projectId), eq(estimates.name, input.name)))
            .limit(1);

          if (clash[0] && clash[0].id !== input.id) {
            throw errors.conflict(`This project already has an estimate called "${input.name}".`, {
              name: input.name,
              estimateId: clash[0].id,
            });
          }
        }

        const updated = await tx
          .update(estimates)
          .set({
            name: input.name,
            description: input.description,
            type: input.type,
            updatedAt: new Date(),
          })
          .where(and(eq(estimates.id, input.id), eq(estimates.workspaceId, workspaceId)))
          .returning({ id: estimates.id });

        if (!updated[0]) throw errors.notFound('estimate');
        return { id: updated[0].id };
      });
    }),

  activate: workspaceProcedure
    .meta({
      permission: 'project:manage_settings',
      ai: {
        expose: true,
        description:
          'Make an estimate scale the one a project estimates with, or turn estimation off by passing active: false. Activating deactivates whichever scale was active before — a project never has two. Existing estimates on work items are left alone.',
        mutation: true,
        risk: 'medium',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid, active: z.boolean().default(true) }))
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      return ctx.db.transaction(async (tx) => {
        const found = await tx
          .select({ id: estimates.id, projectId: estimates.projectId })
          .from(estimates)
          .where(and(eq(estimates.id, input.id), eq(estimates.workspaceId, workspaceId)))
          .limit(1);

        const estimate = found[0];
        if (!estimate) throw errors.notFound('estimate');

        // Clearing first, in the same transaction, is what keeps "at most one
        // active per project" true for any concurrent reader.
        if (input.active) await deactivateAll(tx, estimate.projectId);

        await tx
          .update(estimates)
          .set({ isActive: input.active, updatedAt: new Date() })
          .where(eq(estimates.id, input.id));

        return { id: input.id, projectId: estimate.projectId, isActive: input.active };
      });
    }),

  delete: workspaceProcedure
    .meta({
      permission: 'project:manage_settings',
      ai: {
        expose: true,
        description:
          'Delete an estimate scale and all of its points. Fails while any work item is still sized with one of those points — re-size or clear those items first. Deactivate the scale instead if the goal is only to stop using it.',
        mutation: true,
        risk: 'destructive',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      return ctx.db.transaction(async (tx) => {
        const found = await tx
          .select({ id: estimates.id, name: estimates.name })
          .from(estimates)
          .where(and(eq(estimates.id, input.id), eq(estimates.workspaceId, workspaceId)))
          .limit(1);

        const estimate = found[0];
        if (!estimate) throw errors.notFound('estimate');

        const pointRows = await tx
          .select({ id: estimatePoints.id })
          .from(estimatePoints)
          .where(
            and(
              eq(estimatePoints.estimateId, input.id),
              eq(estimatePoints.workspaceId, workspaceId),
            ),
          );

        const pointIds = pointRows.map((p) => p.id);
        const inUse = pointIds.length ? await countItemsUsing(tx, workspaceId, pointIds) : 0;

        if (inUse > 0) {
          throw errors.conflict(
            `"${estimate.name}" is still in use: ${inUse} work ${inUse === 1 ? 'item is' : 'items are'} sized with it. Clear or re-size ${inUse === 1 ? 'that item' : 'those items'} first, or deactivate the scale instead of deleting it.`,
            {
              reason: 'estimate_in_use',
              estimateId: estimate.id,
              workItemCount: inUse,
              pointIds,
            },
          );
        }

        // Points cascade from here; the guard above is what makes that safe.
        await tx
          .delete(estimates)
          .where(and(eq(estimates.id, input.id), eq(estimates.workspaceId, workspaceId)));

        return { id: input.id };
      });
    }),

  createPoint: workspaceProcedure
    .meta({
      permission: 'project:manage_settings',
      ai: {
        expose: true,
        description:
          'Add one point to an estimate scale — a value the user can size work with. `weight` is the number velocity and burndown math uses; leave it out and the value is used when it is numeric.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        estimateId: uuid,
        value: z.string().trim().min(1).max(60),
        weight: z.number().finite().min(0).optional(),
        /** Stable ordinal for importers and analytics. Assigned when omitted. */
        key: z.number().int().min(0).max(10_000).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      return ctx.db.transaction(async (tx) => {
        const found = await tx
          .select({ id: estimates.id })
          .from(estimates)
          .where(and(eq(estimates.id, input.estimateId), eq(estimates.workspaceId, workspaceId)))
          .limit(1);

        if (!found[0]) throw errors.notFound('estimate');

        const lastRows = await tx
          .select({ key: estimatePoints.key, position: estimatePoints.position })
          .from(estimatePoints)
          .where(eq(estimatePoints.estimateId, input.estimateId))
          .orderBy(desc(estimatePoints.key))
          .limit(1);

        const key = input.key ?? (lastRows[0]?.key ?? 0) + 1;

        const keyClash = await tx
          .select({ id: estimatePoints.id })
          .from(estimatePoints)
          .where(and(eq(estimatePoints.estimateId, input.estimateId), eq(estimatePoints.key, key)))
          .limit(1);

        if (keyClash[0]) {
          throw errors.conflict(
            `This scale already has a point with key ${key}. Omit "key" to have the next free one assigned.`,
            { reason: 'key_taken', key, pointId: keyClash[0].id },
          );
        }

        const lastPosition = await tx
          .select({ position: estimatePoints.position })
          .from(estimatePoints)
          .where(eq(estimatePoints.estimateId, input.estimateId))
          .orderBy(desc(estimatePoints.position))
          .limit(1);

        const numeric = Number(input.value);
        const inserted = await tx
          .insert(estimatePoints)
          .values({
            workspaceId,
            estimateId: input.estimateId,
            key,
            value: input.value,
            weight: input.weight ?? (Number.isFinite(numeric) ? numeric : 0),
            position: append(lastPosition[0]?.position ?? null),
          })
          .returning({ id: estimatePoints.id, key: estimatePoints.key });

        const created = inserted[0];
        if (!created) throw errors.internal('estimate point insert returned no row');
        return created;
      });
    }),

  updatePoint: workspaceProcedure
    .meta({
      permission: 'project:manage_settings',
      ai: {
        expose: true,
        description:
          'Change a point’s displayed value or its weight. Prefer this over delete-then-create, which would strand every work item already sized with the point.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        value: z.string().trim().min(1).max(60).optional(),
        weight: z.number().finite().min(0).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const updated = await ctx.db
        .update(estimatePoints)
        .set({ value: input.value, weight: input.weight, updatedAt: new Date() })
        .where(
          and(eq(estimatePoints.id, input.id), eq(estimatePoints.workspaceId, ctx.workspace.id)),
        )
        .returning({ id: estimatePoints.id });

      if (!updated[0]) throw errors.notFound('estimate point');
      return { id: updated[0].id };
    }),

  deletePoint: workspaceProcedure
    .meta({
      permission: 'project:manage_settings',
      ai: {
        expose: true,
        description:
          'Remove one point from an estimate scale. Fails while work items are still sized with it — re-size those items first, so no estimate is silently cleared.',
        mutation: true,
        risk: 'destructive',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      return ctx.db.transaction(async (tx) => {
        const found = await tx
          .select({ id: estimatePoints.id, value: estimatePoints.value })
          .from(estimatePoints)
          .where(and(eq(estimatePoints.id, input.id), eq(estimatePoints.workspaceId, workspaceId)))
          .limit(1);

        const point = found[0];
        if (!point) throw errors.notFound('estimate point');

        const inUse = await countItemsUsing(tx, workspaceId, [input.id]);
        if (inUse > 0) {
          throw errors.conflict(
            `${inUse} work ${inUse === 1 ? 'item is' : 'items are'} sized "${point.value}". Re-size ${inUse === 1 ? 'it' : 'them'} before removing this point.`,
            { reason: 'point_in_use', pointId: point.id, workItemCount: inUse },
          );
        }

        await tx
          .delete(estimatePoints)
          .where(and(eq(estimatePoints.id, input.id), eq(estimatePoints.workspaceId, workspaceId)));

        return { id: input.id };
      });
    }),

  reorderPoint: workspaceProcedure
    .meta({
      permission: 'project:manage_settings',
      ai: {
        expose: true,
        description:
          'Move a point to a new slot on its scale. Display order only — it does not change any point’s key, weight, or which work items carry it.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        /** Destination slot on the scale. Clamped server-side. */
        index: z.number().int().min(0),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      return ctx.db.transaction(async (tx) => {
        const found = await tx
          .select({ id: estimatePoints.id, estimateId: estimatePoints.estimateId })
          .from(estimatePoints)
          .where(and(eq(estimatePoints.id, input.id), eq(estimatePoints.workspaceId, workspaceId)))
          .limit(1);

        const point = found[0];
        if (!point) throw errors.notFound('estimate point');

        const siblings = await tx
          .select({ id: estimatePoints.id, sortOrder: estimatePoints.position })
          .from(estimatePoints)
          .where(eq(estimatePoints.estimateId, point.estimateId))
          .orderBy(asc(estimatePoints.position), asc(estimatePoints.key));

        const others = siblings.filter((s) => s.id !== input.id);
        const { sortOrder: position, shouldRebalance } = positionForIndex(others, input.index);

        await tx
          .update(estimatePoints)
          .set({ position, updatedAt: new Date() })
          .where(eq(estimatePoints.id, input.id));

        // The gap between neighbours ran out. The move above still landed
        // correctly; spread the scale so the next one has room.
        if (shouldRebalance) {
          const ordered = [...others];
          ordered.splice(Math.min(input.index, ordered.length), 0, {
            id: input.id,
            sortOrder: position,
          });
          const spread = rebalance(ordered.length);

          for (let i = 0; i < ordered.length; i++) {
            const row = ordered[i];
            const next = spread[i];
            if (!row || next === undefined) continue;
            await tx
              .update(estimatePoints)
              .set({ position: next })
              .where(eq(estimatePoints.id, row.id));
          }
        }

        return { id: input.id, position, rebalanced: shouldRebalance };
      });
    }),
});

/**
 * Clear the active flag across a project so a new holder can take it.
 *
 * Called inside the transaction that sets the new one, which is what makes
 * "at most one active estimate per project" observable rather than aspirational.
 */
async function deactivateAll(tx: Transaction, projectId: string): Promise<void> {
  await tx
    .update(estimates)
    .set({ isActive: false, updatedAt: new Date() })
    .where(and(eq(estimates.projectId, projectId), eq(estimates.isActive, true)));
}

/** How many live work items are sized with any of these points. */
async function countItemsUsing(
  tx: Transaction,
  workspaceId: string,
  pointIds: string[],
): Promise<number> {
  const counted = await tx
    .select({ items: count() })
    .from(workItems)
    .where(
      and(
        inArray(workItems.estimatePointId, pointIds),
        eq(workItems.workspaceId, workspaceId),
        isNull(workItems.deletedAt),
      ),
    );

  return counted[0]?.items ?? 0;
}
