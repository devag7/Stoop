import {
  type SQL,
  and,
  asc,
  count,
  cycles,
  desc,
  eq,
  inArray,
  isNull,
  projects,
  workItems,
} from '@sprintwire/db';
import { LIMITS, errors } from '@sprintwire/shared';
import { z } from 'zod';
import { recordActivity } from '../lib/activity.js';
import { append } from '../lib/ordering.js';
import { router, workspaceProcedure } from '../trpc.js';

/**
 * Cycles — time-boxed sprints.
 *
 * Membership is the `cycle_id` column on `work_items`, not a join table: an item
 * is in at most one cycle at a time, and modelling that as a column rather than
 * a many-to-many is what makes "the current sprint" a single index lookup and
 * makes double-booking impossible rather than merely discouraged. Modules, which
 * genuinely overlap, use a join table instead — see module.ts.
 *
 * Both `addWorkItems` and `removeWorkItems` are therefore plain updates of that
 * column, scoped to the cycle's own project so an item cannot be pulled into a
 * sprint belonging to a different project.
 */

const uuid = z.string().uuid();
const cycleStatus = z.enum(['draft', 'upcoming', 'active', 'completed', 'cancelled']);
const idList = z.array(uuid).min(1).max(LIMITS.bulkOperationItems);

export const cycleRouter = router({
  list: workspaceProcedure
    .meta({
      permission: 'project:read',
      ai: {
        expose: true,
        description:
          'List cycles (sprints), newest first. Filter by status "active" to answer questions about the sprint currently in flight; use cycle.byId once you have the id and need its scope.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        projectId: uuid.optional(),
        statuses: z.array(cycleStatus).max(5).optional(),
        limit: z.number().int().min(1).max(200).default(50),
      }),
    )
    .query(async ({ ctx, input }) => {
      const where: SQL[] = [eq(cycles.workspaceId, ctx.workspace.id), isNull(cycles.deletedAt)];

      if (input.projectId) where.push(eq(cycles.projectId, input.projectId));
      if (input.statuses?.length === 1 && input.statuses[0]) {
        where.push(eq(cycles.status, input.statuses[0]));
      }

      const rows = await ctx.db
        .select({
          id: cycles.id,
          projectId: cycles.projectId,
          name: cycles.name,
          description: cycles.description,
          status: cycles.status,
          startDate: cycles.startDate,
          endDate: cycles.endDate,
          ownerId: cycles.ownerId,
          completedAt: cycles.completedAt,
          sortOrder: cycles.sortOrder,
        })
        .from(cycles)
        .where(and(...where))
        .orderBy(desc(cycles.startDate), asc(cycles.sortOrder), asc(cycles.id))
        .limit(input.limit + 1);

      const filtered = input.statuses?.length
        ? rows.filter((c) => input.statuses?.includes(c.status))
        : rows;

      const hasMore = filtered.length > input.limit;
      return {
        cycles: hasMore ? filtered.slice(0, input.limit) : filtered,
        hasMore,
      };
    }),

  byId: workspaceProcedure
    .meta({
      permission: 'project:read',
      ai: {
        expose: true,
        description:
          'Fetch one cycle with a count of the work items in it. For the items themselves call workItem.list with this cycleId, which supports filtering and paging.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db
        .select()
        .from(cycles)
        .where(
          and(
            eq(cycles.id, input.id),
            eq(cycles.workspaceId, ctx.workspace.id),
            isNull(cycles.deletedAt),
          ),
        )
        .limit(1);

      const cycle = rows[0];
      if (!cycle) throw errors.notFound('cycle');

      const counted = await ctx.db
        .select({ items: count() })
        .from(workItems)
        .where(
          and(
            eq(workItems.cycleId, cycle.id),
            eq(workItems.workspaceId, ctx.workspace.id),
            isNull(workItems.deletedAt),
          ),
        );

      return { ...cycle, workItemCount: counted[0]?.items ?? 0 };
    }),

  create: workspaceProcedure
    .meta({
      permission: 'cycle:manage',
      ai: {
        expose: true,
        description:
          'Create a cycle (sprint) in a project. Creating it does not put any work in it — follow up with cycle.addWorkItems.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        projectId: uuid,
        name: z.string().trim().min(1).max(200),
        description: z.string().max(10_000).optional(),
        status: cycleStatus.default('draft'),
        startDate: z.string().date().optional(),
        endDate: z.string().date().optional(),
        ownerId: uuid.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;
      const userId = ctx.actor.userId;

      if (input.startDate && input.endDate && input.endDate < input.startDate) {
        throw errors.conflict('A cycle cannot end before it starts.', {
          startDate: input.startDate,
          endDate: input.endDate,
        });
      }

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
          .select({ id: cycles.id })
          .from(cycles)
          .where(and(eq(cycles.projectId, input.projectId), eq(cycles.name, input.name)))
          .limit(1);

        if (clash[0]) {
          throw errors.conflict(`This project already has a cycle called "${input.name}".`, {
            name: input.name,
          });
        }

        const lastRows = await tx
          .select({ sortOrder: cycles.sortOrder })
          .from(cycles)
          .where(and(eq(cycles.projectId, input.projectId), isNull(cycles.deletedAt)))
          .orderBy(desc(cycles.sortOrder))
          .limit(1);

        const inserted = await tx
          .insert(cycles)
          .values({
            workspaceId,
            projectId: input.projectId,
            name: input.name,
            description: input.description,
            status: input.status,
            startDate: input.startDate,
            endDate: input.endDate,
            ownerId: input.ownerId,
            sortOrder: append(lastRows[0]?.sortOrder ?? null),
            createdById: userId,
          })
          .returning({ id: cycles.id, name: cycles.name });

        const created = inserted[0];
        if (!created) throw errors.internal('cycle insert returned no row');
        return created;
      });
    }),

  update: workspaceProcedure
    .meta({
      permission: 'cycle:manage',
      ai: {
        expose: true,
        description:
          'Update a cycle’s name, dates, owner or status. Setting status to "completed" also stamps completedAt, which is what freezes the cycle in velocity reporting.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        name: z.string().trim().min(1).max(200).optional(),
        description: z.string().max(10_000).nullable().optional(),
        status: cycleStatus.optional(),
        startDate: z.string().date().nullable().optional(),
        endDate: z.string().date().nullable().optional(),
        ownerId: uuid.nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const updated = await ctx.db
        .update(cycles)
        .set({
          name: input.name,
          description: input.description,
          status: input.status,
          startDate: input.startDate,
          endDate: input.endDate,
          ownerId: input.ownerId,
          // Completion is derived from status rather than accepted from the
          // caller, so the timestamp and the status can never disagree.
          completedAt:
            input.status === undefined
              ? undefined
              : input.status === 'completed'
                ? new Date()
                : null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(cycles.id, input.id),
            eq(cycles.workspaceId, ctx.workspace.id),
            isNull(cycles.deletedAt),
          ),
        )
        .returning({ id: cycles.id });

      if (!updated[0]) throw errors.notFound('cycle');
      return { id: updated[0].id };
    }),

  delete: workspaceProcedure
    .meta({
      permission: 'cycle:manage',
      ai: {
        expose: true,
        description:
          'Delete a cycle. The work items in it are kept and simply return to the backlog. If the sprint merely ended, set its status to "completed" instead — that preserves it for velocity reporting.',
        mutation: true,
        risk: 'destructive',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      return ctx.db.transaction(async (tx) => {
        const deleted = await tx
          .update(cycles)
          .set({ deletedAt: new Date(), updatedAt: new Date() })
          .where(
            and(
              eq(cycles.id, input.id),
              eq(cycles.workspaceId, workspaceId),
              isNull(cycles.deletedAt),
            ),
          )
          .returning({ id: cycles.id });

        if (!deleted[0]) throw errors.notFound('cycle');

        // Release the members explicitly. The FK would null them on a hard
        // delete, but this is a soft delete, and an item pointing at a deleted
        // cycle is invisible in every sprint view including the backlog.
        const released = await tx
          .update(workItems)
          .set({ cycleId: null, updatedById: ctx.actor.userId, updatedAt: new Date() })
          .where(and(eq(workItems.cycleId, input.id), eq(workItems.workspaceId, workspaceId)))
          .returning({ id: workItems.id });

        return { id: deleted[0].id, releasedWorkItems: released.length };
      });
    }),

  addWorkItems: workspaceProcedure
    .meta({
      permission: 'cycle:manage',
      ai: {
        expose: true,
        description:
          'Put work items into a cycle. An item belongs to one cycle at a time, so this moves anything already in another sprint. Items outside the cycle’s project are skipped rather than moved.',
        mutation: true,
        risk: 'medium',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid, workItemIds: idList }))
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      return ctx.db.transaction(async (tx) => {
        const found = await tx
          .select({ id: cycles.id, projectId: cycles.projectId, name: cycles.name })
          .from(cycles)
          .where(
            and(
              eq(cycles.id, input.id),
              eq(cycles.workspaceId, workspaceId),
              isNull(cycles.deletedAt),
            ),
          )
          .limit(1);

        const cycle = found[0];
        if (!cycle) throw errors.notFound('cycle');

        // Where each item was, so its history can say what it moved from — and
        // so an item already in this cycle records nothing.
        const before = await tx
          .select({ id: workItems.id, cycleId: workItems.cycleId })
          .from(workItems)
          .where(
            and(
              inArray(workItems.id, input.workItemIds),
              eq(workItems.workspaceId, workspaceId),
              eq(workItems.projectId, cycle.projectId),
              isNull(workItems.deletedAt),
            ),
          );

        const previous = new Map(before.map((row) => [row.id, row.cycleId]));
        const priorIds = [
          ...new Set(
            before
              .map((row) => row.cycleId)
              .filter((id): id is string => id !== null && id !== cycle.id),
          ),
        ];

        // Names rather than ids: a cycle can be deleted later, and "moved from
        // Sprint 13" still has to read as something once it is.
        const priorNames = new Map<string, string>();
        if (priorIds.length > 0) {
          const rows = await tx
            .select({ id: cycles.id, name: cycles.name })
            .from(cycles)
            .where(and(inArray(cycles.id, priorIds), eq(cycles.workspaceId, workspaceId)));
          for (const row of rows) priorNames.set(row.id, row.name);
        }

        const moved = await tx
          .update(workItems)
          .set({ cycleId: cycle.id, updatedById: ctx.actor.userId, updatedAt: new Date() })
          .where(
            and(
              inArray(workItems.id, input.workItemIds),
              eq(workItems.workspaceId, workspaceId),
              // A sprint belongs to a project; an item from elsewhere silently
              // joining it would corrupt that project's burndown.
              eq(workItems.projectId, cycle.projectId),
              isNull(workItems.deletedAt),
            ),
          )
          .returning({ id: workItems.id });

        for (const item of moved) {
          const from = previous.get(item.id) ?? null;
          if (from === cycle.id) continue;

          await recordActivity(ctx, {
            entityType: 'work_item',
            entityId: item.id,
            projectId: cycle.projectId,
            action: 'work_item.cycle_changed',
            field: 'cycle',
            oldValue: from ? (priorNames.get(from) ?? null) : null,
            newValue: cycle.name,
          });
        }

        const addedIds = new Set(moved.map((w) => w.id));
        return {
          cycleId: cycle.id,
          added: moved.map((w) => w.id),
          skipped: input.workItemIds.filter((id) => !addedIds.has(id)),
        };
      });
    }),

  removeWorkItems: workspaceProcedure
    .meta({
      permission: 'cycle:manage',
      ai: {
        expose: true,
        description:
          'Take work items out of a cycle and return them to the backlog. The items themselves are untouched — use workItem.delete only if the user actually wants them gone.',
        mutation: true,
        risk: 'medium',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid, workItemIds: idList }))
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      const found = await ctx.db
        .select({ id: cycles.id, name: cycles.name, projectId: cycles.projectId })
        .from(cycles)
        .where(
          and(
            eq(cycles.id, input.id),
            eq(cycles.workspaceId, workspaceId),
            isNull(cycles.deletedAt),
          ),
        )
        .limit(1);

      const cycle = found[0];
      if (!cycle) throw errors.notFound('cycle');

      const released = await ctx.db
        .update(workItems)
        .set({ cycleId: null, updatedById: ctx.actor.userId, updatedAt: new Date() })
        .where(
          and(
            inArray(workItems.id, input.workItemIds),
            eq(workItems.workspaceId, workspaceId),
            eq(workItems.cycleId, input.id),
            isNull(workItems.deletedAt),
          ),
        )
        .returning({ id: workItems.id });

      for (const item of released) {
        await recordActivity(ctx, {
          entityType: 'work_item',
          entityId: item.id,
          projectId: cycle.projectId,
          action: 'work_item.cycle_changed',
          field: 'cycle',
          oldValue: cycle.name,
          newValue: null,
        });
      }

      return { cycleId: input.id, removed: released.map((w) => w.id) };
    }),
});
