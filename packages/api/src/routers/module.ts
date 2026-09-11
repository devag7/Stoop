import {
  type SQL,
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNull,
  modules,
  projects,
  workItemModules,
  workItems,
} from '@sprintwire/db';
import { LIMITS, errors } from '@sprintwire/shared';
import { z } from 'zod';
import { recordActivity } from '../lib/activity.js';
import { append } from '../lib/ordering.js';
import { router, workspaceProcedure } from '../trpc.js';

/**
 * Modules — epics, or any longer-lived grouping of work that is not time-boxed.
 *
 * The difference from a cycle is the cardinality, and it is deliberate. A work
 * item belongs to exactly one cycle (a column on `work_items`) but to any number
 * of modules (`work_item_modules`), because a single piece of work genuinely can
 * serve two initiatives while it can only be done in one sprint.
 */

const uuid = z.string().uuid();
const moduleStatus = z.enum([
  'backlog',
  'planned',
  'in_progress',
  'paused',
  'completed',
  'cancelled',
]);
const idList = z.array(uuid).min(1).max(LIMITS.bulkOperationItems);

export const moduleRouter = router({
  list: workspaceProcedure
    .meta({
      permission: 'project:read',
      ai: {
        expose: true,
        description:
          'List modules (epics). Use this for long-running initiatives; use cycle.list for time-boxed sprints.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        projectId: uuid.optional(),
        statuses: z.array(moduleStatus).max(6).optional(),
        limit: z.number().int().min(1).max(200).default(50),
      }),
    )
    .query(async ({ ctx, input }) => {
      const where: SQL[] = [eq(modules.workspaceId, ctx.workspace.id), isNull(modules.deletedAt)];

      if (input.projectId) where.push(eq(modules.projectId, input.projectId));
      if (input.statuses?.length === 1 && input.statuses[0]) {
        where.push(eq(modules.status, input.statuses[0]));
      }

      const rows = await ctx.db
        .select({
          id: modules.id,
          projectId: modules.projectId,
          name: modules.name,
          description: modules.description,
          status: modules.status,
          startDate: modules.startDate,
          targetDate: modules.targetDate,
          leadId: modules.leadId,
          completedAt: modules.completedAt,
          sortOrder: modules.sortOrder,
        })
        .from(modules)
        .where(and(...where))
        .orderBy(asc(modules.sortOrder), asc(modules.id))
        .limit(input.limit + 1);

      const filtered = input.statuses?.length
        ? rows.filter((m) => input.statuses?.includes(m.status))
        : rows;

      const hasMore = filtered.length > input.limit;
      return {
        modules: hasMore ? filtered.slice(0, input.limit) : filtered,
        hasMore,
      };
    }),

  byId: workspaceProcedure
    .meta({
      permission: 'project:read',
      ai: {
        expose: true,
        description:
          'Fetch one module with a count of the work items in it. For the items themselves, list them from this module’s project and filter, or call module.list to compare several modules.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db
        .select()
        .from(modules)
        .where(
          and(
            eq(modules.id, input.id),
            eq(modules.workspaceId, ctx.workspace.id),
            isNull(modules.deletedAt),
          ),
        )
        .limit(1);

      const found = rows[0];
      if (!found) throw errors.notFound('module');

      const counted = await ctx.db
        .select({ items: count() })
        .from(workItemModules)
        .where(
          and(
            eq(workItemModules.moduleId, found.id),
            eq(workItemModules.workspaceId, ctx.workspace.id),
          ),
        );

      return { ...found, workItemCount: counted[0]?.items ?? 0 };
    }),

  create: workspaceProcedure
    .meta({
      permission: 'module:manage',
      ai: {
        expose: true,
        description:
          'Create a module (epic) in a project. Creating it does not put any work in it — follow up with module.addWorkItems.',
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
        status: moduleStatus.default('backlog'),
        startDate: z.string().date().optional(),
        targetDate: z.string().date().optional(),
        leadId: uuid.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;
      const userId = ctx.actor.userId;

      if (input.startDate && input.targetDate && input.targetDate < input.startDate) {
        throw errors.conflict('A module cannot be due before it starts.', {
          startDate: input.startDate,
          targetDate: input.targetDate,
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
          .select({ id: modules.id })
          .from(modules)
          .where(and(eq(modules.projectId, input.projectId), eq(modules.name, input.name)))
          .limit(1);

        if (clash[0]) {
          throw errors.conflict(`This project already has a module called "${input.name}".`, {
            name: input.name,
          });
        }

        const lastRows = await tx
          .select({ sortOrder: modules.sortOrder })
          .from(modules)
          .where(and(eq(modules.projectId, input.projectId), isNull(modules.deletedAt)))
          .orderBy(desc(modules.sortOrder))
          .limit(1);

        const inserted = await tx
          .insert(modules)
          .values({
            workspaceId,
            projectId: input.projectId,
            name: input.name,
            description: input.description,
            status: input.status,
            startDate: input.startDate,
            targetDate: input.targetDate,
            leadId: input.leadId,
            sortOrder: append(lastRows[0]?.sortOrder ?? null),
            createdById: userId,
          })
          .returning({ id: modules.id, name: modules.name });

        const created = inserted[0];
        if (!created) throw errors.internal('module insert returned no row');
        return created;
      });
    }),

  update: workspaceProcedure
    .meta({
      permission: 'module:manage',
      ai: {
        expose: true,
        description:
          'Update a module’s name, dates, lead or status. Setting status to "completed" also stamps completedAt.',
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
        status: moduleStatus.optional(),
        startDate: z.string().date().nullable().optional(),
        targetDate: z.string().date().nullable().optional(),
        leadId: uuid.nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const updated = await ctx.db
        .update(modules)
        .set({
          name: input.name,
          description: input.description,
          status: input.status,
          startDate: input.startDate,
          targetDate: input.targetDate,
          leadId: input.leadId,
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
            eq(modules.id, input.id),
            eq(modules.workspaceId, ctx.workspace.id),
            isNull(modules.deletedAt),
          ),
        )
        .returning({ id: modules.id });

      if (!updated[0]) throw errors.notFound('module');
      return { id: updated[0].id };
    }),

  delete: workspaceProcedure
    .meta({
      permission: 'module:manage',
      ai: {
        expose: true,
        description:
          'Delete a module. Its work items are kept and simply stop being grouped by it. If the initiative merely finished, set its status to "completed" instead.',
        mutation: true,
        risk: 'destructive',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      return ctx.db.transaction(async (tx) => {
        const deleted = await tx
          .update(modules)
          .set({ deletedAt: new Date(), updatedAt: new Date() })
          .where(
            and(
              eq(modules.id, input.id),
              eq(modules.workspaceId, workspaceId),
              isNull(modules.deletedAt),
            ),
          )
          .returning({ id: modules.id });

        if (!deleted[0]) throw errors.notFound('module');

        // The membership rows carry no history of their own, and a soft delete
        // would leave them pointing at a module nothing can show.
        await tx
          .delete(workItemModules)
          .where(
            and(
              eq(workItemModules.moduleId, input.id),
              eq(workItemModules.workspaceId, workspaceId),
            ),
          );

        return { id: deleted[0].id };
      });
    }),

  addWorkItems: workspaceProcedure
    .meta({
      permission: 'module:manage',
      ai: {
        expose: true,
        description:
          'Add work items to a module. An item can be in several modules at once, so this adds rather than moves. Items outside the module’s project are skipped.',
        mutation: true,
        risk: 'medium',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid, workItemIds: idList }))
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      return ctx.db.transaction(async (tx) => {
        const found = await tx
          .select({ id: modules.id, projectId: modules.projectId, name: modules.name })
          .from(modules)
          .where(
            and(
              eq(modules.id, input.id),
              eq(modules.workspaceId, workspaceId),
              isNull(modules.deletedAt),
            ),
          )
          .limit(1);

        const mod = found[0];
        if (!mod) throw errors.notFound('module');

        // Resolve the ids against the module's own project before writing. This
        // is what makes a stale or cross-tenant id a skip rather than a
        // foreign-key error halfway through the batch.
        const eligible = await tx
          .select({ id: workItems.id })
          .from(workItems)
          .where(
            and(
              inArray(workItems.id, input.workItemIds),
              eq(workItems.workspaceId, workspaceId),
              eq(workItems.projectId, mod.projectId),
              isNull(workItems.deletedAt),
            ),
          );

        let inserted: { workItemId: string }[] = [];
        if (eligible.length > 0) {
          inserted = await tx
            .insert(workItemModules)
            .values(
              eligible.map((item) => ({
                workspaceId,
                workItemId: item.id,
                moduleId: mod.id,
              })),
            )
            // Adding an item that is already in the module is a no-op, not an
            // error — the caller asked for a state, not for a transition.
            .onConflictDoNothing()
            .returning({ workItemId: workItemModules.workItemId });
        }

        // Only the rows this insert created. An item that was already in the
        // module was not added to it just now, and saying so would be false.
        for (const row of inserted) {
          await recordActivity(ctx, {
            entityType: 'work_item',
            entityId: row.workItemId,
            projectId: mod.projectId,
            action: 'work_item.module_added',
            field: 'modules',
            newValue: mod.name,
          });
        }

        const addedIds = new Set(eligible.map((w) => w.id));
        return {
          moduleId: mod.id,
          added: eligible.map((w) => w.id),
          skipped: input.workItemIds.filter((id) => !addedIds.has(id)),
        };
      });
    }),

  removeWorkItems: workspaceProcedure
    .meta({
      permission: 'module:manage',
      ai: {
        expose: true,
        description:
          'Remove work items from a module. The items themselves and their membership of any other module are untouched.',
        mutation: true,
        risk: 'medium',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid, workItemIds: idList }))
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      const found = await ctx.db
        .select({ id: modules.id, name: modules.name, projectId: modules.projectId })
        .from(modules)
        .where(
          and(
            eq(modules.id, input.id),
            eq(modules.workspaceId, workspaceId),
            isNull(modules.deletedAt),
          ),
        )
        .limit(1);

      const mod = found[0];
      if (!mod) throw errors.notFound('module');

      const removed = await ctx.db
        .delete(workItemModules)
        .where(
          and(
            eq(workItemModules.moduleId, input.id),
            eq(workItemModules.workspaceId, workspaceId),
            inArray(workItemModules.workItemId, input.workItemIds),
          ),
        )
        .returning({ workItemId: workItemModules.workItemId });

      for (const row of removed) {
        await recordActivity(ctx, {
          entityType: 'work_item',
          entityId: row.workItemId,
          projectId: mod.projectId,
          action: 'work_item.module_removed',
          field: 'modules',
          oldValue: mod.name,
        });
      }

      return { moduleId: input.id, removed: removed.map((r) => r.workItemId) };
    }),
});
