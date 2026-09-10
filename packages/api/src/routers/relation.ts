import {
  type SQL,
  and,
  eq,
  inArray,
  isNull,
  or,
  projects,
  workItemRelations,
  workItems,
} from '@sprintwire/db';
import { topics } from '@sprintwire/realtime';
import { errors } from '@sprintwire/shared';
import { z } from 'zod';

import type { WorkspaceContext } from '../context.js';
import { router, workspaceProcedure } from '../trpc.js';

/**
 * Links between work items — blocks, duplicates, relates to.
 *
 * `work_item_relations` has been in the schema since migration 0001 with a
 * unique triple, a no-self-reference check, three indexes, and no procedure
 * that could write a row. Sub-items existed (`parent_id`); the other half of
 * "sub-items and relations" did not.
 *
 * ## One row, read both ways
 *
 * `blocks` and `blocked_by` are the same fact stated from two ends. Storing
 * both means keeping two rows in agreement forever, and the first path that
 * writes one without the other leaves a backlog where A blocks B and B is
 * blocked by nothing. So a relation is stored **once**, canonically, and the
 * inverse is produced on read:
 *
 *   `blocked_by`   is stored as `blocks` with the ends swapped
 *   `relates_to`   is symmetric; stored once, matched from either end
 *   `duplicates`   is directional and has no inverse in the enum, stored as-is
 *
 * The consequence worth knowing: `list` returns rows that are not all rows in
 * the table. A relation where the item is the *target* comes back with its
 * type inverted, because that is what the item's own page has to show.
 */

const uuid = z.string().uuid();

/** What a caller may ask for. `blocked_by` is accepted and never stored. */
const relationType = z.enum(['blocks', 'blocked_by', 'relates_to', 'duplicates']);
type RelationType = z.infer<typeof relationType>;

/** How a stored type reads from the other end. */
const INVERSE: Record<string, RelationType> = {
  blocks: 'blocked_by',
  blocked_by: 'blocks',
  relates_to: 'relates_to',
  duplicates: 'duplicates',
};

/**
 * The canonical form of a request.
 *
 * Only `blocked_by` moves. Everything else is already the form it is stored
 * in, and rewriting a symmetric relation's ends would make two identical
 * requests produce two different rows.
 */
function canonical(input: { sourceId: string; targetId: string; relationType: RelationType }) {
  if (input.relationType === 'blocked_by') {
    return { sourceId: input.targetId, targetId: input.sourceId, relationType: 'blocks' as const };
  }
  return input;
}

/**
 * Both items exist, in this workspace, and are not deleted.
 *
 * Checked before any write. Tenancy is never inferred from an id (CONTEXT §9),
 * and a relation is the one shape that carries a *second* id — an item from
 * another workspace named as the target would otherwise create a row pointing
 * across the boundary, which row-level security on the relations table alone
 * would not catch.
 */
async function reachableItems(
  ctx: WorkspaceContext,
  ids: string[],
): Promise<Array<{ id: string; projectId: string }>> {
  const rows = await ctx.db
    .select({ id: workItems.id, projectId: workItems.projectId })
    .from(workItems)
    .where(
      and(
        eq(workItems.workspaceId, ctx.workspace.id),
        inArray(workItems.id, ids),
        isNull(workItems.deletedAt),
      ),
    );

  if (rows.length !== new Set(ids).size) throw errors.notFound('work item');
  return rows;
}

/**
 * Both items changed shape, so both boards have to hear about it.
 *
 * On the project topic and as `workItem.updated`, which is what every other
 * work-item mutation uses — a board is already subscribed there, and a second
 * event vocabulary for the same fact is a second thing to keep in step.
 */
function announceBoth(ctx: WorkspaceContext, items: Array<{ id: string; projectId: string }>) {
  for (const item of items) {
    ctx.emit({
      topic: topics.project(ctx.workspace.id, item.projectId),
      type: 'workItem.updated',
      payload: { id: item.id },
    });
  }
}

function eitherEnd(itemId: string): SQL {
  const predicate = or(
    eq(workItemRelations.sourceId, itemId),
    eq(workItemRelations.targetId, itemId),
  );
  if (!predicate) throw errors.internal('relation predicate collapsed');
  return predicate;
}

export const relationRouter = router({
  /**
   * Everything linked to one item, from either end.
   *
   * A row where the item is the target comes back inverted — the item's page
   * asks "what is my relationship to that", and the stored direction answers
   * the opposite question half the time.
   */
  list: workspaceProcedure
    .meta({
      permission: 'work_item:read',
      ai: {
        expose: true,
        description:
          'List what one work item is linked to — what it blocks, what blocks it, what it duplicates or relates to. Relations are directional and this answers from the given item’s point of view, so a blocker appears as "blocked_by" here regardless of which end stored it.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), workItemId: uuid }))
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db
        .select({
          id: workItemRelations.id,
          sourceId: workItemRelations.sourceId,
          targetId: workItemRelations.targetId,
          relationType: workItemRelations.relationType,
          createdAt: workItemRelations.createdAt,
        })
        .from(workItemRelations)
        .where(
          and(eq(workItemRelations.workspaceId, ctx.workspace.id), eitherEnd(input.workItemId)),
        );

      const related = rows.map((row) =>
        row.sourceId === input.workItemId ? row.targetId : row.sourceId,
      );

      // What the other end actually *is*, in one query. Without this a client
      // has an id and nothing to render, and resolving them one at a time is
      // an N+1 on a panel that shows on every item.
      const items =
        related.length === 0
          ? []
          : await ctx.db
              .select({
                id: workItems.id,
                title: workItems.title,
                sequence: workItems.sequence,
                projectKey: projects.key,
                stateId: workItems.stateId,
              })
              .from(workItems)
              .innerJoin(projects, eq(projects.id, workItems.projectId))
              .where(
                and(
                  eq(workItems.workspaceId, ctx.workspace.id),
                  inArray(workItems.id, related),
                  isNull(workItems.deletedAt),
                ),
              );

      const byId = new Map(items.map((item) => [item.id, item]));

      const relations = rows.flatMap((row) => {
        const outgoing = row.sourceId === input.workItemId;
        const otherId = outgoing ? row.targetId : row.sourceId;
        const other = byId.get(otherId);

        // A relation whose other end has been deleted is dropped rather than
        // returned as an id with no title. The row survives the soft delete on
        // purpose — restoring the item restores the link — but there is
        // nothing useful to render meanwhile.
        if (!other) return [];

        return [
          {
            id: row.id,
            relatedItemId: otherId,
            relatedTitle: other.title,
            relatedIdentifier: `${other.projectKey}-${other.sequence}`,
            /** Stated from `workItemId`'s point of view. */
            relationType: outgoing
              ? row.relationType
              : (INVERSE[row.relationType] ?? row.relationType),
            createdAt: row.createdAt,
          },
        ];
      });

      return { relations };
    }),

  /**
   * Link two items.
   *
   * `work_item:update` rather than a permission of its own: a relation changes
   * what both items mean, and anyone who can edit an item can already express
   * the same thing in its description.
   */
  add: workspaceProcedure
    .meta({
      permission: 'work_item:update',
      ai: {
        expose: true,
        description:
          'Link two work items — one blocks another, duplicates it, or simply relates to it. Pass blocked_by to say the first item is blocked by the second; it is stored as the inverse, so asking for it twice from either end cannot produce two contradictory links.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z
        .object({
          workspaceId: uuid.optional(),
          sourceId: uuid,
          targetId: uuid,
          relationType,
        })
        .refine((value) => value.sourceId !== value.targetId, 'an item cannot relate to itself'),
    )
    .mutation(async ({ ctx, input }) => {
      const items = await reachableItems(ctx, [input.sourceId, input.targetId]);

      const row = canonical(input);

      const [created] = await ctx.db
        .insert(workItemRelations)
        .values({
          workspaceId: ctx.workspace.id,
          sourceId: row.sourceId,
          targetId: row.targetId,
          relationType: row.relationType,
          createdById: ctx.actor.userId,
        })
        // The triple is unique. Asking twice is not an error worth failing a
        // caller over — it is the state they asked for.
        .onConflictDoNothing()
        .returning({ id: workItemRelations.id });

      announceBoth(ctx, items);

      return { id: created?.id ?? null, created: Boolean(created) };
    }),

  /**
   * Unlink, from either end.
   *
   * Takes the two items and the type rather than a relation id, because the
   * caller reading `list` from the target's side never saw the stored id's
   * direction — and an id-based remove would work from one end and 404 from
   * the other.
   */
  remove: workspaceProcedure
    .meta({
      permission: 'work_item:update',
      ai: {
        expose: true,
        description:
          'Remove a link between two work items. Works from either end and with either direction of a blocks/blocked_by pair.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        sourceId: uuid,
        targetId: uuid,
        relationType,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // Both ends are resolved before the delete, for the same reason `add`
      // does it: the second id is not covered by the row-level policy on the
      // relations table, and the announcement needs their projects anyway.
      const items = await reachableItems(ctx, [input.sourceId, input.targetId]);
      const row = canonical(input);

      const [removed] = await ctx.db
        .delete(workItemRelations)
        .where(
          and(
            eq(workItemRelations.workspaceId, ctx.workspace.id),
            eq(workItemRelations.sourceId, row.sourceId),
            eq(workItemRelations.targetId, row.targetId),
            eq(workItemRelations.relationType, row.relationType),
          ),
        )
        .returning({ id: workItemRelations.id });

      if (!removed) throw errors.notFound('relation');

      announceBoth(ctx, items);

      return removed;
    }),
});
