import {
  type SQL,
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  labels,
  sql,
  threads,
  users,
  workItemAssignees,
  workItemLabels,
  workItems,
} from '@sprintwire/db';
import { topics } from '@sprintwire/realtime';
import { LIMITS, errors } from '@sprintwire/shared';
import { z } from 'zod';
import type { WorkspaceContext } from '../context.js';
import { notify, recordActivity } from '../lib/activity.js';
import { positionForIndex, rebalance } from '../lib/ordering.js';
import { insertWorkItem } from '../lib/work-item-create.js';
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

/**
 * Announce a change to a work item.
 *
 * Until Phase 4 only `move` did this, so a board showed you other people's
 * drags and nothing else: creating an item, editing it, assigning it, archiving
 * it or deleting it all committed in silence. Phase 2's exit criterion did not
 * catch it because that spec drives `workItem.move` — deliberately, and for
 * good reasons — which is precisely the one path that emitted.
 *
 * Announced, not published: the choke point stamps the workspace's write
 * counter inside the transaction and publishes only once it has committed, so a
 * mutation that fails afterwards tells nobody about a change that did not
 * happen.
 *
 * The topic is the project, because that is what a board subscribes to. An item
 * with no project cannot be shown on one, so there is nothing to announce.
 */
function announce(
  ctx: WorkspaceContext,
  projectId: string | null | undefined,
  type: string,
  payload: Record<string, unknown>,
): void {
  if (!projectId) return;
  ctx.emit({ topic: topics.project(ctx.workspace.id, projectId), type, payload });
}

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
        /**
         * `inArray`, not `= ANY(${...})`.
         *
         * Drizzle interpolates a JavaScript array as a comma-separated
         * parameter list, so `ANY(${ids})` becomes `ANY($2)` for one id and
         * `ANY($2, $3)` for two — the first hands Postgres a bare uuid where it
         * expects an array literal, and the second is a syntax error. Neither
         * had ever run: the filter was in the input schema with nothing in the
         * product calling it, so a query that could not execute looked exactly
         * like a query nobody used.
         */
        where.push(
          sql`EXISTS (
            SELECT 1 FROM ${workItemAssignees}
            WHERE ${workItemAssignees.workItemId} = ${workItems.id}
              AND ${inArray(workItemAssignees.userId, input.assigneeIds)}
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
      const items = hasMore ? rows.slice(0, input.limit) : rows;

      return {
        items,
        hasMore,
        // What makes a board scannable rather than merely correct. Fetched as
        // four queries for the whole page rather than four per card: a column
        // of thirty items would otherwise be a hundred and twenty round trips,
        // which is fine in a demo and unusable in a real backlog.
        ...(await facetsFor(
          ctx,
          items.map((item) => item.id),
        )),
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
          // An item can sit in several modules, so the panel needs the whole set
          // to show which chips are on.
          modules: { columns: { moduleId: true } },
        },
      });

      if (!item) throw errors.notFound('work item');

      return {
        ...item,
        assigneeIds: item.assignees.map((a) => a.userId),
        labelIds: item.labels.map((l) => l.labelId),
        moduleIds: item.modules.map((m) => m.moduleId),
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
      return ctx.db.transaction(async (tx) => {
        const created = await insertWorkItem(ctx, tx, input);
        await recordActivity(ctx, {
          entityType: 'work_item',
          entityId: created.id,
          projectId: input.projectId,
          action: 'work_item.created',
        });
        announce(ctx, input.projectId, 'workItem.created', {
          id: created.id,
          projectId: input.projectId,
        });
        return { id: created.id, identifier: created.identifier };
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

      // Read first, so the history can say what a field changed *from*. A log
      // that only records the new value cannot answer "what was the due date
      // before somebody moved it", which is the question it exists for.
      const [before] = await ctx.db
        .select({
          title: workItems.title,
          description: workItems.description,
          stateId: workItems.stateId,
          priority: workItems.priority,
          cycleId: workItems.cycleId,
          parentId: workItems.parentId,
          estimatePointId: workItems.estimatePointId,
          startDate: workItems.startDate,
          targetDate: workItems.targetDate,
        })
        .from(workItems)
        .where(
          and(
            eq(workItems.id, input.id),
            eq(workItems.workspaceId, ctx.workspace.id),
            isNull(workItems.deletedAt),
          ),
        )
        .limit(1);

      if (!before) throw errors.notFound('work item');

      // A vector of the old wording keeps matching the old wording. Cleared
      // only when the text really changed — a save-on-blur resends it unchanged,
      // and re-embedding that would spend a provider call on nothing.
      const textChanged =
        (input.title !== undefined && input.title !== before.title) ||
        (input.description !== undefined && input.description !== before.description);

      const updated = await ctx.db
        .update(workItems)
        .set({
          ...(textChanged ? { embedding: null } : {}),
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
        .returning({ id: workItems.id, projectId: workItems.projectId });

      if (!updated[0]) throw errors.notFound('work item');

      // One row per field that actually changed. A panel that saves a field on
      // blur sends it even when nothing was edited, and recording those would
      // bury the real changes under "changed title from X to X".
      const tracked = [
        'title',
        'description',
        'stateId',
        'priority',
        'cycleId',
        'parentId',
        'estimatePointId',
        'startDate',
        'targetDate',
      ] as const;

      for (const field of tracked) {
        const next = input[field];
        if (next === undefined || next === before[field]) continue;

        await recordActivity(ctx, {
          entityType: 'work_item',
          entityId: input.id,
          projectId: updated[0].projectId,
          action: 'work_item.updated',
          field,
          // A description can be a hundred thousand characters. The history
          // says it changed; the item itself holds the text.
          ...(field === 'description' ? {} : { oldValue: before[field], newValue: next }),
        });
      }

      announce(ctx, updated[0].projectId, 'workItem.updated', { id: updated[0].id });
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
        .returning({ id: workItems.id, projectId: workItems.projectId });

      if (!updated[0]) throw errors.notFound('work item');
      await recordActivity(ctx, {
        entityType: 'work_item',
        entityId: updated[0].id,
        projectId: updated[0].projectId,
        action: input.archived ? 'work_item.archived' : 'work_item.restored',
      });
      announce(ctx, updated[0].projectId, 'workItem.archived', {
        id: updated[0].id,
        archived: input.archived,
      });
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
        .returning({ id: workItems.id, projectId: workItems.projectId });

      if (!deleted[0]) throw errors.notFound('work item');
      // Soft delete, so the row — and this history — survives for anybody
      // following a link to it later.
      await recordActivity(ctx, {
        entityType: 'work_item',
        entityId: deleted[0].id,
        projectId: deleted[0].projectId,
        action: 'work_item.deleted',
      });
      announce(ctx, deleted[0].projectId, 'workItem.deleted', { id: deleted[0].id });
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
          // The project comes back too, because the board that has to hear
          // about this subscribes by project.
          .select({ id: workItems.id, projectId: workItems.projectId, title: workItems.title })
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

        const previous = await tx
          .select({ userId: workItemAssignees.userId })
          .from(workItemAssignees)
          .where(eq(workItemAssignees.workItemId, input.id));
        const before = previous.map((row) => row.userId).sort();
        const after = [...new Set(input.userIds)].sort();

        await tx.delete(workItemAssignees).where(eq(workItemAssignees.workItemId, input.id));

        if (input.userIds.length) {
          await tx
            .insert(workItemAssignees)
            .values(input.userIds.map((id) => ({ workspaceId, workItemId: input.id, userId: id })));
        }

        if (before.join(',') !== after.join(',')) {
          await recordActivity(ctx, {
            entityType: 'work_item',
            entityId: input.id,
            projectId: found[0].projectId,
            action: 'work_item.assigned',
            field: 'assignees',
            oldValue: before,
            newValue: after,
          });
        }

        // Only the people newly on it, and never yourself. Somebody already
        // assigned who is kept on does not need telling again, and assigning
        // yourself is not news.
        const newlyAssigned = after.filter(
          (userId) => !before.includes(userId) && userId !== ctx.actor.userId,
        );
        if (newlyAssigned.length > 0) {
          await notify(
            ctx,
            newlyAssigned.map((userId) => ({
              userId,
              type: 'assignment' as const,
              entityType: 'work_item' as const,
              entityId: input.id,
              title: `Assigned to you: ${found[0]?.title ?? 'a task'}`,
              url: `/i/${input.id}`,
            })),
          );
        }

        announce(ctx, found[0].projectId, 'workItem.assigned', {
          id: input.id,
          assigneeIds: input.userIds,
        });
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
          .select({ id: workItems.id, projectId: workItems.projectId })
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

        const previous = await tx
          .select({ labelId: workItemLabels.labelId })
          .from(workItemLabels)
          .where(eq(workItemLabels.workItemId, input.id));
        const before = previous.map((row) => row.labelId).sort();
        const after = [...new Set(input.labelIds)].sort();

        await tx.delete(workItemLabels).where(eq(workItemLabels.workItemId, input.id));

        if (input.labelIds.length) {
          await tx
            .insert(workItemLabels)
            .values(
              input.labelIds.map((id) => ({ workspaceId, workItemId: input.id, labelId: id })),
            );
        }

        if (before.join(',') !== after.join(',')) {
          await recordActivity(ctx, {
            entityType: 'work_item',
            entityId: input.id,
            projectId: found[0].projectId,
            action: 'work_item.labelled',
            field: 'labels',
            oldValue: before,
            newValue: after,
          });
        }

        // Announced like every other change to an item. It was the one write
        // here that published nothing, so a label added in one tab never
        // reached a board open in another.
        announce(ctx, found[0].projectId, 'workItem.updated', { id: input.id });

        return { id: input.id, labelIds: input.labelIds };
      });
    }),
});

/**
 * The things a card shows besides its title.
 *
 * Deliberately returned as flat lists keyed by work item rather than nested
 * into the rows. The board re-renders on every realtime event, and rebuilding a
 * nested tree each time costs more than the lookup maps the client builds once.
 */
async function facetsFor(ctx: WorkspaceContext, ids: string[]) {
  if (ids.length === 0) {
    return { assignees: [], itemLabels: [], commentCounts: [], subItemCounts: [] };
  }

  const [assigneeRows, labelRows, commentRows, subItemRows] = await Promise.all([
    ctx.db
      .select({
        workItemId: workItemAssignees.workItemId,
        userId: users.id,
        name: users.name,
        image: users.image,
      })
      .from(workItemAssignees)
      .innerJoin(users, eq(users.id, workItemAssignees.userId))
      .where(inArray(workItemAssignees.workItemId, ids)),

    ctx.db
      .select({
        workItemId: workItemLabels.workItemId,
        labelId: labels.id,
        name: labels.name,
        color: labels.color,
      })
      .from(workItemLabels)
      .innerJoin(labels, eq(labels.id, workItemLabels.labelId))
      .where(inArray(workItemLabels.workItemId, ids)),

    // The comment count is the item's thread's message count, because a work
    // item comment is a message — there is no comment table to count.
    ctx.db
      .select({ workItemId: threads.ownerWorkItemId, count: threads.messageCount })
      .from(threads)
      .where(and(inArray(threads.ownerWorkItemId, ids), isNull(threads.deletedAt))),

    ctx.db
      .select({ parentId: workItems.parentId, count: sql<number>`count(*)::int` })
      .from(workItems)
      .where(and(inArray(workItems.parentId, ids), isNull(workItems.deletedAt)))
      .groupBy(workItems.parentId),
  ]);

  return {
    assignees: assigneeRows,
    itemLabels: labelRows,
    commentCounts: commentRows
      .filter((row): row is { workItemId: string; count: number } => row.workItemId !== null)
      .map((row) => ({ workItemId: row.workItemId, count: row.count })),
    subItemCounts: subItemRows
      .filter((row): row is { parentId: string; count: number } => row.parentId !== null)
      .map((row) => ({ workItemId: row.parentId, count: Number(row.count) })),
  };
}
