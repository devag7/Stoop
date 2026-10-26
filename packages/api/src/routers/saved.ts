import {
  type SQL,
  and,
  asc,
  channels,
  desc,
  eq,
  inArray,
  isNull,
  lte,
  messages,
  or,
  savedItems,
  threads,
  workItems,
} from '@sprintwire/db';
import { errors } from '@sprintwire/shared';
import { z } from 'zod';

import { visibleTo } from '../lib/channel-access.js';
import { router, workspaceProcedure } from '../trpc.js';

/**
 * "Come back to this."
 *
 * Slack calls it Later, Linear has no equivalent, and everybody who uses
 * either ends up sending themselves a message instead. It is the cheapest
 * feature in the product and one of the most used, because it is the answer to
 * the thing that actually happens: you are reading something in the middle of
 * doing something else.
 *
 * ## Every row here is private
 *
 * Row-level security scopes to the workspace, and a saved item sits inside
 * that boundary — the same shape as a private channel or a personal saved
 * view. So `user_id` is on every predicate below, and it is the procedure
 * layer's job, not the policy's.
 *
 * ## Saving is not a read grant
 *
 * A message saved from a channel you were in, in a channel you are later
 * removed from, must stop being readable — so the list re-checks visibility on
 * every read rather than trusting that you could see it when you saved it. The
 * row survives; the content does not come back.
 */

const uuid = z.string().uuid();

/**
 * A saved message is readable if its channel is — or if it hangs off something
 * that is not a channel at all.
 *
 * A work item's comments live in a thread owned by the work item, so
 * `ownerChannelId` is null and the workspace policy is the whole answer. Only
 * a channel thread needs `visibleTo`, and the LEFT JOIN makes the null case
 * explicit rather than accidentally excluding every comment in the product.
 */
function readableMessage(userId: string): SQL {
  const predicate = or(isNull(threads.ownerChannelId), visibleTo(userId));
  if (!predicate) throw errors.internal('saved message visibility predicate collapsed');
  return predicate;
}

const SAVED_COLUMNS = {
  id: savedItems.id,
  messageId: savedItems.messageId,
  workItemId: savedItems.workItemId,
  documentId: savedItems.documentId,
  note: savedItems.note,
  remindAt: savedItems.remindAt,
  completedAt: savedItems.completedAt,
  createdAt: savedItems.createdAt,
} as const;

/** Exactly one target, which is what the check constraint says too. */
const target = z
  .object({
    messageId: uuid.optional(),
    workItemId: uuid.optional(),
    documentId: uuid.optional(),
  })
  .refine(
    (value) => [value.messageId, value.workItemId, value.documentId].filter(Boolean).length === 1,
    { message: 'Save exactly one of a message, a work item or a document.' },
  );

export const savedRouter = router({
  list: workspaceProcedure
    .meta({
      permission: 'workspace:read',
      ai: {
        expose: true,
        description:
          'List what the caller has saved for later — messages, work items and documents they marked to come back to. Returns the caller’s own saved items only; there is no way to read anybody else’s.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        /** `false` hides what has been ticked off. The default view. */
        includeCompleted: z.boolean().default(false),
        /** Only items whose reminder time has arrived. Drives the inbox badge. */
        dueOnly: z.boolean().default(false),
        limit: z.number().int().min(1).max(200).default(100),
      }),
    )
    .query(async ({ ctx, input }) => {
      const where = [
        eq(savedItems.workspaceId, ctx.workspace.id),
        eq(savedItems.userId, ctx.actor.userId),
      ];
      if (!input.includeCompleted) where.push(isNull(savedItems.completedAt));
      if (input.dueOnly) where.push(lte(savedItems.remindAt, new Date()));

      const rows = await ctx.db
        .select(SAVED_COLUMNS)
        .from(savedItems)
        .where(and(...where))
        // Anything with a reminder that has arrived, then the rest by age. A
        // list sorted only by creation buries the thing you asked to be
        // reminded about under everything you saved since.
        .orderBy(asc(savedItems.remindAt), desc(savedItems.createdAt))
        .limit(input.limit);

      if (rows.length === 0) return { items: [], titles: {} as Record<string, string> };

      // Titles are joined in on the read, not stored on the row. A work item
      // renamed after it was saved must show its current name, and a copy taken
      // at save time is a copy that goes stale immediately.
      const titles: Record<string, string> = {};

      const itemIds = rows.map((row) => row.workItemId).filter((id): id is string => Boolean(id));
      if (itemIds.length > 0) {
        const found = await ctx.db
          .select({ id: workItems.id, title: workItems.title })
          .from(workItems)
          .where(
            and(
              eq(workItems.workspaceId, ctx.workspace.id),
              isNull(workItems.deletedAt),
              inArray(workItems.id, itemIds),
            ),
          );
        for (const item of found) titles[item.id] = item.title;
      }

      const messageIds = rows.map((row) => row.messageId).filter((id): id is string => Boolean(id));
      if (messageIds.length > 0) {
        // Re-checked in the query, not filtered afterwards. Being removed from
        // a channel has to take its messages away from a list built while you
        // were still in it, and a predicate the database applies cannot be
        // forgotten by a later edit the way a loop can.
        const found = await ctx.db
          .select({ id: messages.id, body: messages.body })
          .from(messages)
          .innerJoin(threads, eq(threads.id, messages.threadId))
          .leftJoin(channels, eq(channels.id, threads.ownerChannelId))
          .where(
            and(
              eq(messages.workspaceId, ctx.workspace.id),
              isNull(messages.deletedAt),
              inArray(messages.id, messageIds),
              readableMessage(ctx.actor.userId),
            ),
          );

        for (const message of found) titles[message.id] = message.body.slice(0, 140);
      }

      return { items: rows, titles };
    }),

  add: workspaceProcedure
    .meta({
      permission: 'workspace:read',
      ai: {
        expose: true,
        description:
          'Save a message, work item or document for the caller to come back to, optionally with a reminder time and a private note. Saving is idempotent — saving the same thing twice updates the existing entry rather than making a second one.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z
        .object({
          workspaceId: uuid.optional(),
          note: z.string().trim().max(500).optional(),
          remindAt: z.coerce.date().optional(),
        })
        .and(target),
    )
    .mutation(async ({ ctx, input }) => {
      // Saving something you cannot read would let an id be used to discover
      // that it exists, and would put a row in a list that can never render.
      if (input.workItemId) {
        const [item] = await ctx.db
          .select({ id: workItems.id })
          .from(workItems)
          .where(
            and(
              eq(workItems.id, input.workItemId),
              eq(workItems.workspaceId, ctx.workspace.id),
              isNull(workItems.deletedAt),
            ),
          )
          .limit(1);
        if (!item) throw errors.notFound('work item');
      }

      if (input.messageId) {
        const [message] = await ctx.db
          .select({ id: messages.id })
          .from(messages)
          .innerJoin(threads, eq(threads.id, messages.threadId))
          .leftJoin(channels, eq(channels.id, threads.ownerChannelId))
          .where(
            and(
              eq(messages.id, input.messageId),
              eq(messages.workspaceId, ctx.workspace.id),
              isNull(messages.deletedAt),
              readableMessage(ctx.actor.userId),
            ),
          )
          .limit(1);
        // NOT_FOUND for a message in a channel the caller is not in, not
        // FORBIDDEN — otherwise saving is an oracle for which private
        // conversations exist.
        if (!message) throw errors.notFound('message');
      }

      const values = {
        workspaceId: ctx.workspace.id,
        // Always the caller. No input names a user, so there is no shape of
        // call that saves something into a colleague's list.
        userId: ctx.actor.userId,
        ...(input.messageId ? { messageId: input.messageId } : {}),
        ...(input.workItemId ? { workItemId: input.workItemId } : {}),
        ...(input.documentId ? { documentId: input.documentId } : {}),
        ...(input.note ? { note: input.note } : {}),
        ...(input.remindAt ? { remindAt: input.remindAt } : {}),
      };

      const column = input.messageId
        ? savedItems.messageId
        : input.workItemId
          ? savedItems.workItemId
          : savedItems.documentId;
      const value = (input.messageId ?? input.workItemId ?? input.documentId) as string;

      // Idempotent by hand rather than by `onConflictDoUpdate`: the unique
      // indexes are partial (one per target column), and a partial index is not
      // a conflict target Postgres will accept without naming the predicate.
      const [existing] = await ctx.db
        .select({ id: savedItems.id })
        .from(savedItems)
        .where(
          and(
            eq(savedItems.userId, ctx.actor.userId),
            eq(savedItems.workspaceId, ctx.workspace.id),
            eq(column, value),
          ),
        )
        .limit(1);

      if (existing) {
        const [updated] = await ctx.db
          .update(savedItems)
          .set({
            ...(input.note === undefined ? {} : { note: input.note }),
            // A new time re-arms the reminder: `remindedAt` is what says one was
            // already delivered, and it is for the old time.
            ...(input.remindAt === undefined ? {} : { remindAt: input.remindAt, remindedAt: null }),
            // Saving again un-completes it. "Save this" on something already
            // ticked off means you want it back, not that nothing happened.
            completedAt: null,
          })
          .where(eq(savedItems.id, existing.id))
          .returning(SAVED_COLUMNS);
        if (!updated) throw errors.internal('the saved item update returned no row');
        return updated;
      }

      const [created] = await ctx.db.insert(savedItems).values(values).returning(SAVED_COLUMNS);
      if (!created) throw errors.internal('the saved item insert returned no row');
      return created;
    }),

  setCompleted: workspaceProcedure
    .meta({
      permission: 'workspace:read',
      ai: {
        expose: true,
        description:
          'Tick a saved item off, or put it back. Only the caller’s own items can be changed.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid, completed: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const [updated] = await ctx.db
        .update(savedItems)
        .set({ completedAt: input.completed ? new Date() : null })
        .where(
          and(
            eq(savedItems.id, input.id),
            eq(savedItems.workspaceId, ctx.workspace.id),
            eq(savedItems.userId, ctx.actor.userId),
          ),
        )
        .returning(SAVED_COLUMNS);

      if (!updated) throw errors.notFound('saved item');
      return updated;
    }),

  remove: workspaceProcedure
    .meta({
      permission: 'workspace:read',
      ai: {
        expose: true,
        description: 'Remove one of the caller’s saved items.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      // A hard delete, and deliberately: this row is one person's bookmark. A
      // soft-deleted bookmark is a row nobody can see and nobody can recover,
      // kept forever for an audit trail that has no audience.
      const removed = await ctx.db
        .delete(savedItems)
        .where(
          and(
            eq(savedItems.id, input.id),
            eq(savedItems.workspaceId, ctx.workspace.id),
            eq(savedItems.userId, ctx.actor.userId),
          ),
        )
        .returning({ id: savedItems.id });

      if (removed.length === 0) throw errors.notFound('saved item');
      return { id: input.id };
    }),
});
