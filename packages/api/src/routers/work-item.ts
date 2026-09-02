import {
  type SQL,
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  projects,
  sql,
  states,
  workItemAssignees,
  workItemLabels,
  workItems,
} from '@sprintwire/db';
import { topics } from '@sprintwire/realtime';
import { LIMITS, errors } from '@sprintwire/shared';
import { z } from 'zod';
import { recordActivity } from '../lib/activity.js';
import { positionForIndex, rebalance } from '../lib/ordering.js';
import { router, workspaceProcedure } from '../trpc.js';

/**
 * Work items — the unit of work.
 *
 * This router is the reference for every other one. Note what each procedure
 * declares: a permission (enforced by the choke point) and, where the AI should
 * reach it, an `ai` block. The tool registry derives the model-facing schema
 * from the Zod input, so a tool is never written twice and cannot drift from
 * the API. See docs/PROJECT.md section 7.
 *
 * Dynamic predicates are collected into an explicitly typed `SQL[]`. That is a
 * readability choice for filters that vary by input — it is not a performance
 * workaround, and drizzle's relational `with` is used freely where it reads
 * better. Both typecheck in about a second across this package.
 */

const uuid = z.string().uuid();
const priority = z.enum(['urgent', 'high', 'medium', 'low', 'none']);

export const workItemRouter = router({
  list: workspaceProcedure
    .meta({
      permission: 'work_item:read',
      ai: {
        expose: true,
        description:
          'List work items with optional filters. Use this to answer what exists, what is in progress, or what is assigned to someone. Filter here rather than fetching everything and filtering yourself.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        projectId: uuid.optional(),
        cycleId: uuid.optional(),
        stateIds: z.array(uuid).max(50).optional(),
        assigneeIds: z.array(uuid).max(50).optional(),
        priorities: z.array(priority).optional(),
        parentId: uuid.nullable().optional(),
        includeArchived: z.boolean().default(false),
        search: z.string().trim().max(200).optional(),
        orderBy: z
          .enum(['sortOrder', 'created', 'updated', 'priority', 'target'])
          .default('sortOrder'),
        limit: z.number().int().min(1).max(200).default(50),
      }),
    )
    .query(async ({ ctx, input }) => {
      const where: SQL[] = [
        eq(workItems.workspaceId, ctx.workspace.id),
        isNull(workItems.deletedAt),
      ];

      if (input.projectId) where.push(eq(workItems.projectId, input.projectId));
      if (input.cycleId) where.push(eq(workItems.cycleId, input.cycleId));
      if (input.stateIds?.length) where.push(inArray(workItems.stateId, input.stateIds));
      if (input.priorities?.length) where.push(inArray(workItems.priority, input.priorities));
      if (!input.includeArchived) where.push(isNull(workItems.archivedAt));

      // `parentId: null` means top-level only; omitting it means no filter at
      // all. Different questions, kept distinguishable.
      if (input.parentId === null) where.push(isNull(workItems.parentId));
      else if (input.parentId) where.push(eq(workItems.parentId, input.parentId));

      if (input.search) {
        where.push(
          sql`${workItems.searchTsv} @@ websearch_to_tsquery('sprintwire_english', ${input.search})`,
        );
      }

      if (input.assigneeIds?.length) {
        where.push(
          sql`EXISTS (
            SELECT 1 FROM ${workItemAssignees}
            WHERE ${workItemAssignees.workItemId} = ${workItems.id}
              AND ${workItemAssignees.userId} = ANY(${input.assigneeIds})
          )`,
        );
      }

      const orderBy: SQL =
        input.orderBy === 'created'
          ? desc(workItems.createdAt)
          : input.orderBy === 'updated'
            ? desc(workItems.updatedAt)
            : input.orderBy === 'priority'
              ? asc(workItems.priority)
              : input.orderBy === 'target'
                ? asc(workItems.targetDate)
                : asc(workItems.sortOrder);

      const rows = await ctx.db
        .select()
        .from(workItems)
        .where(and(...where))
        .orderBy(orderBy, asc(workItems.id))
        .limit(input.limit + 1);

      const hasMore = rows.length > input.limit;
      return {
        items: hasMore ? rows.slice(0, input.limit) : rows,
        hasMore,
      };
    }),

  byId: workspaceProcedure
    .meta({
      permission: 'work_item:read',
      ai: {
        expose: true,
        description: 'Fetch one work item in full, including its assignees and labels.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .query(async ({ ctx, input }) => {
      // One round trip. Drizzle assembles the relations server-side, so this
      // beats issuing separate queries for assignees and labels.
      const item = await ctx.db.query.workItems.findFirst({
        where: and(
          eq(workItems.id, input.id),
          eq(workItems.workspaceId, ctx.workspace.id),
          isNull(workItems.deletedAt),
        ),
        with: {
          assignees: { columns: { userId: true } },
          labels: { columns: { labelId: true } },
          state: { columns: { id: true, name: true, group: true, color: true } },
          project: { columns: { id: true, name: true, key: true } },
        },
      });

      if (!item) throw errors.notFound('work item');

      return {
        ...item,
        assigneeIds: item.assignees.map((a) => a.userId),
        labelIds: item.labels.map((l) => l.labelId),
      };
    }),

  create: workspaceProcedure
    .meta({
      permission: 'work_item:create',
      ai: {
        expose: true,
        description:
          'Create a work item. The human-readable identifier is assigned automatically from the project key.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        projectId: uuid,
        title: z.string().trim().min(1).max(LIMITS.workItemTitle),
        description: z.string().max(100_000).optional(),
        stateId: uuid.optional(),
        priority: priority.default('none'),
        parentId: uuid.optional(),
        cycleId: uuid.optional(),
        assigneeIds: z.array(uuid).max(20).optional(),
        labelIds: z.array(uuid).max(50).optional(),
        startDate: z.string().date().optional(),
        targetDate: z.string().date().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;
      const userId = ctx.actor.userId;

      return ctx.db.transaction(async (tx) => {
        // Claim the sequence atomically. A read-then-write here would let two
        // concurrent creates collide on the (project, sequence) unique index.
        const claimed = await tx
          .update(projects)
          .set({ workItemSequence: sql`${projects.workItemSequence} + 1` })
          .where(
            and(
              eq(projects.id, input.projectId),
              eq(projects.workspaceId, workspaceId),
              // A soft-deleted project must stop issuing identifiers. Without
              // this it keeps incrementing its sequence and filing new work
              // into a project nothing lists — items that exist, hold numbers,
              // and are invisible everywhere.
              isNull(projects.deletedAt),
            ),
          )
          .returning({ sequence: projects.workItemSequence, key: projects.key });

        const project = claimed[0];
        if (!project) throw errors.notFound('project');

        let stateId = input.stateId;
        if (!stateId) {
          const defaults = await tx
            .select({ id: states.id })
            .from(states)
            .where(and(eq(states.projectId, input.projectId), eq(states.isDefault, true)))
            .limit(1);
          stateId = defaults[0]?.id;
        }

        const lastRows = await tx
          .select({ sortOrder: workItems.sortOrder })
          .from(workItems)
          .where(
            and(
              eq(workItems.projectId, input.projectId),
              stateId ? eq(workItems.stateId, stateId) : isNull(workItems.stateId),
            ),
          )
          .orderBy(desc(workItems.sortOrder))
          .limit(1);

        const inserted = await tx
          .insert(workItems)
          .values({
            workspaceId,
            projectId: input.projectId,
            sequence: project.sequence,
            title: input.title,
            description: input.description,
            stateId,
            priority: input.priority,
            parentId: input.parentId,
            cycleId: input.cycleId,
            startDate: input.startDate,
            targetDate: input.targetDate,
            sortOrder: (lastRows[0]?.sortOrder ?? 0) + 1024,
            createdById: userId,
            updatedById: userId,
          })
          .returning({ id: workItems.id, sequence: workItems.sequence });

        const created = inserted[0];
        if (!created) throw errors.internal('work item insert returned no row');

        if (input.assigneeIds?.length) {
          await tx
            .insert(workItemAssignees)
            .values(
              input.assigneeIds.map((id) => ({ workspaceId, workItemId: created.id, userId: id })),
            );
        }

        if (input.labelIds?.length) {
          await tx
            .insert(workItemLabels)
            .values(
              input.labelIds.map((id) => ({ workspaceId, workItemId: created.id, labelId: id })),
            );
        }

        return {
          id: created.id,
          identifier: `${project.key}-${created.sequence}`,
        };
      });
    }),

  update: workspaceProcedure
    .meta({
      permission: 'work_item:update',
      ai: {
        expose: true,
        description:
          'Update fields on an existing work item. Prefer this over deleting and recreating, which loses comments, history, and links.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        title: z.string().trim().min(1).max(LIMITS.workItemTitle).optional(),
        description: z.string().max(100_000).nullable().optional(),
        stateId: uuid.nullable().optional(),
        priority: priority.optional(),
        cycleId: uuid.nullable().optional(),
        parentId: uuid.nullable().optional(),
        estimatePointId: uuid.nullable().optional(),
        startDate: z.string().date().nullable().optional(),
        targetDate: z.string().date().nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (input.parentId === input.id) {
        throw errors.conflict('A work item cannot be its own parent.');
      }

      const updated = await ctx.db
        .update(workItems)
        .set({
          title: input.title,
          description: input.description,
          stateId: input.stateId,
          priority: input.priority,
          cycleId: input.cycleId,
          parentId: input.parentId,
          estimatePointId: input.estimatePointId,
          startDate: input.startDate,
          targetDate: input.targetDate,
          updatedById: ctx.actor.userId,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(workItems.id, input.id),
            eq(workItems.workspaceId, ctx.workspace.id),
            isNull(workItems.deletedAt),
          ),
        )
        .returning({ id: workItems.id });

      if (!updated[0]) throw errors.notFound('work item');
      return { id: updated[0].id };
    }),

  move: workspaceProcedure
    .meta({
      permission: 'work_item:transition',
      ai: {
        expose: true,
        description:
          'Move a work item into a workflow state at a given position. This is what a drag on the board does.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        stateId: uuid,
        /** Destination slot in the target column. Clamped server-side. */
        index: z.number().int().min(0),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;
      const userId = ctx.actor.userId;

      return ctx.db.transaction(async (tx) => {
        const found = await tx
          // `stateId` is read so the activity row can say what it changed
          // *from*. A history entry that records only the new value tells you
          // where something ended up and never how it got there.
          .select({ id: workItems.id, projectId: workItems.projectId, stateId: workItems.stateId })
          .from(workItems)
          .where(
            and(
              eq(workItems.id, input.id),
              eq(workItems.workspaceId, workspaceId),
              isNull(workItems.deletedAt),
            ),
          )
          .limit(1);

        const item = found[0];
        if (!item) throw errors.notFound('work item');

        const siblings = await tx
          .select({ id: workItems.id, sortOrder: workItems.sortOrder })
          .from(workItems)
          .where(
            and(
              eq(workItems.projectId, item.projectId),
              eq(workItems.stateId, input.stateId),
              isNull(workItems.deletedAt),
              isNull(workItems.archivedAt),
            ),
          )
          .orderBy(asc(workItems.sortOrder));

        const others = siblings.filter((s) => s.id !== input.id);
        const { sortOrder, shouldRebalance } = positionForIndex(others, input.index);

        await tx
          .update(workItems)
          .set({ stateId: input.stateId, sortOrder, updatedById: userId, updatedAt: new Date() })
          .where(eq(workItems.id, input.id));

        // The gap ran out. The move above still landed in the right place;
        // spread the column so the next drop has room.
        let finalSortOrder = sortOrder;

        if (shouldRebalance) {
          const ordered = [...others];
          ordered.splice(Math.min(input.index, ordered.length), 0, { id: input.id, sortOrder });
          const spread = rebalance(ordered.length);

          for (let i = 0; i < ordered.length; i++) {
            const row = ordered[i];
            const next = spread[i];
            if (!row || next === undefined) continue;
            await tx.update(workItems).set({ sortOrder: next }).where(eq(workItems.id, row.id));
            // Report what was actually written, not the midpoint computed
            // before the spread. A client that places the card optimistically
            // from this value would otherwise render it in the wrong slot until
            // the next fetch — a visible bug that only appears once a column has
            // been reordered enough times to exhaust the gap.
            if (row.id === input.id) finalSortOrder = next;
          }
        }

        // The durable half, in the same transaction as the move itself. A
        // history that can disagree with the thing it describes is worse than
        // no history — see `lib/activity.ts`.
        await recordActivity(ctx, {
          entityType: 'work_item',
          entityId: input.id,
          projectId: item.projectId,
          action: 'work_item.state_changed',
          field: 'stateId',
          oldValue: item.stateId,
          newValue: input.stateId,
        });

        // Announced, not published. The choke point stamps this workspace's
        // write counter inside this transaction and publishes once it has
        // committed — so a move that fails below announces nothing, and no
        // other board is told about a card that did not actually move.
        ctx.emit({
          topic: topics.project(workspaceId, item.projectId),
          type: 'workItem.moved',
          payload: {
            id: input.id,
            projectId: item.projectId,
            stateId: input.stateId,
            sortOrder: finalSortOrder,
            rebalanced: shouldRebalance,
          },
        });

        return {
          id: input.id,
          stateId: input.stateId,
          sortOrder: finalSortOrder,
          rebalanced: shouldRebalance,
        };
      });
    }),

  archive: workspaceProcedure
    .meta({
      permission: 'work_item:update',
      ai: {
        expose: true,
        description:
          'Archive a work item, or restore one. Archived items leave the board but are retained. Prefer this over delete.',
        mutation: true,
        risk: 'medium',
      },
    })
    .input(
      z.object({ workspaceId: uuid.optional(), id: uuid, archived: z.boolean().default(true) }),
    )
    .mutation(async ({ ctx, input }) => {
      const updated = await ctx.db
        .update(workItems)
        .set({
          archivedAt: input.archived ? new Date() : null,
          updatedById: ctx.actor.userId,
        })
        .where(and(eq(workItems.id, input.id), eq(workItems.workspaceId, ctx.workspace.id)))
        .returning({ id: workItems.id });

      if (!updated[0]) throw errors.notFound('work item');
      return { id: updated[0].id, archived: input.archived };
    }),

  delete: workspaceProcedure
    .meta({
      permission: 'work_item:delete',
      ai: {
        expose: true,
        description:
          'Delete a work item. Irreversible from the user’s point of view — archive instead unless deletion was explicitly asked for.',
        mutation: true,
        risk: 'destructive',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      const deleted = await ctx.db
        .update(workItems)
        .set({ deletedAt: new Date(), updatedById: ctx.actor.userId })
        .where(
          and(
            eq(workItems.id, input.id),
            eq(workItems.workspaceId, ctx.workspace.id),
            isNull(workItems.deletedAt),
          ),
        )
        .returning({ id: workItems.id });

      if (!deleted[0]) throw errors.notFound('work item');
      return { id: deleted[0].id };
    }),

  setAssignees: workspaceProcedure
    .meta({
      permission: 'work_item:assign',
      ai: {
        expose: true,
        description:
          'Replace the full set of assignees on a work item. Pass every user who should end up assigned, not only the additions.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid, userIds: z.array(uuid).max(20) }))
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      return ctx.db.transaction(async (tx) => {
        const found = await tx
          .select({ id: workItems.id })
          .from(workItems)
          .where(
            and(
              eq(workItems.id, input.id),
              eq(workItems.workspaceId, workspaceId),
              isNull(workItems.deletedAt),
            ),
          )
          .limit(1);
        if (!found[0]) throw errors.notFound('work item');

        await tx.delete(workItemAssignees).where(eq(workItemAssignees.workItemId, input.id));

        if (input.userIds.length) {
          await tx
            .insert(workItemAssignees)
            .values(input.userIds.map((id) => ({ workspaceId, workItemId: input.id, userId: id })));
        }

        return { id: input.id, assigneeIds: input.userIds };
      });
    }),

  setLabels: workspaceProcedure
    .meta({
      permission: 'work_item:update',
      ai: {
        expose: true,
        description:
          'Replace the full set of labels on a work item. Pass every label that should end up applied, not only the additions.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid, labelIds: z.array(uuid).max(50) }))
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      return ctx.db.transaction(async (tx) => {
        const found = await tx
          .select({ id: workItems.id })
          .from(workItems)
          .where(
            and(
              eq(workItems.id, input.id),
              eq(workItems.workspaceId, workspaceId),
              isNull(workItems.deletedAt),
            ),
          )
          .limit(1);
        if (!found[0]) throw errors.notFound('work item');

        await tx.delete(workItemLabels).where(eq(workItemLabels.workItemId, input.id));

        if (input.labelIds.length) {
          await tx
            .insert(workItemLabels)
            .values(
              input.labelIds.map((id) => ({ workspaceId, workItemId: input.id, labelId: id })),
            );
        }

        return { id: input.id, labelIds: input.labelIds };
      });
    }),
});
