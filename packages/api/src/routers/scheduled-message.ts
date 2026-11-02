import { and, asc, channels, eq, inArray, scheduledMessages, sql } from '@stoop/db';
import { errors } from '@stoop/shared';
import { z } from 'zod';
import { assertCanPost, readVisibleChannel } from '../lib/channel-access.js';
import { MESSAGE_BODY_MAX, mentionSchema } from '../lib/message/schema.js';
import { readVisibleMessage } from '../lib/message/thread.js';
import { wakeAt } from '../lib/wake.js';
import { router, workspaceProcedure } from '../trpc.js';

/**
 * Send later.
 *
 * A scheduled message is a row waiting for a time. When the time comes the server
 * posts it by calling `message.send` as the author (`apps/server/src/jobs`), so
 * everything a live send checks — membership, an archived channel, mentions,
 * notifications, the realtime event — happens at the moment of sending, not at
 * the moment of scheduling. What is checked *here* is only that the author could
 * post now, so an obviously impossible message is refused while they are still
 * looking at it.
 *
 * Private to the author. Row-level security scopes to the workspace and stops
 * there; every read and write below is also scoped to `ctx.actor.userId`, and no
 * input names a user.
 */

const uuid = z.string().uuid();

/** Far enough for "after my leave", near enough that nobody schedules into the void. */
const MAX_AHEAD_DAYS = 120;
/** A message due this soon is a send, not a schedule — and it keeps a clock skew from posting instantly. */
const MIN_AHEAD_MS = 5_000;
/** Pending messages per person. A bound, so a loop somewhere cannot fill the table. */
const MAX_PENDING = 100;

const COLUMNS = {
  id: scheduledMessages.id,
  channelId: scheduledMessages.channelId,
  replyToMessageId: scheduledMessages.replyToMessageId,
  body: scheduledMessages.body,
  sendAt: scheduledMessages.sendAt,
  status: scheduledMessages.status,
  error: scheduledMessages.error,
  createdAt: scheduledMessages.createdAt,
};

function assertSendWindow(sendAt: Date, now = new Date()): void {
  const ahead = sendAt.getTime() - now.getTime();
  if (ahead < MIN_AHEAD_MS) throw errors.invalid('Pick a time in the future.', { field: 'sendAt' });
  if (ahead > MAX_AHEAD_DAYS * 86_400_000) {
    throw errors.invalid(`Messages can be scheduled up to ${MAX_AHEAD_DAYS} days ahead.`, {
      field: 'sendAt',
    });
  }
}

export const scheduledMessageRouter = router({
  create: workspaceProcedure
    .meta({ permission: 'channel:post' })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        channelId: uuid,
        replyToMessageId: uuid.optional(),
        body: z.string().trim().min(1).max(MESSAGE_BODY_MAX),
        bodyRich: z.record(z.string(), z.unknown()).optional(),
        mentions: z.array(mentionSchema).max(50).default([]),
        sendAt: z.coerce.date(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      assertSendWindow(input.sendAt);

      const channel = await readVisibleChannel(ctx, input.channelId);
      if (channel.archivedAt) {
        throw errors.conflict('This channel is archived, so nothing can be scheduled into it.');
      }
      await assertCanPost(ctx, input.channelId);

      if (input.replyToMessageId) {
        const parent = await readVisibleMessage(ctx, input.replyToMessageId);
        if (parent.channelId !== input.channelId) throw errors.notFound('message');
      }

      const [pending] = await ctx.db
        .select({ count: sql<number>`count(*)::int` })
        .from(scheduledMessages)
        .where(
          and(
            eq(scheduledMessages.workspaceId, ctx.workspace.id),
            eq(scheduledMessages.authorId, ctx.actor.userId),
            eq(scheduledMessages.status, 'pending'),
          ),
        );
      if ((pending?.count ?? 0) >= MAX_PENDING) {
        throw errors.conflict(
          `You have ${MAX_PENDING} messages scheduled already. Send or delete some first.`,
        );
      }

      const [created] = await ctx.db
        .insert(scheduledMessages)
        .values({
          workspaceId: ctx.workspace.id,
          // Always the caller: there is no input that names anyone else.
          authorId: ctx.actor.userId,
          channelId: input.channelId,
          ...(input.replyToMessageId ? { replyToMessageId: input.replyToMessageId } : {}),
          body: input.body,
          ...(input.bodyRich ? { bodyRich: input.bodyRich } : {}),
          mentions: input.mentions,
          sendAt: input.sendAt,
        })
        .returning(COLUMNS);
      if (!created) throw errors.internal('the scheduled message insert returned no row');
      wakeAt(ctx, created.sendAt);
      return created;
    }),

  list: workspaceProcedure
    .meta({ permission: 'channel:read' })
    .input(z.object({ workspaceId: uuid.optional() }).default({}))
    .query(async ({ ctx }) => {
      const rows = await ctx.db
        .select({
          ...COLUMNS,
          channelName: channels.name,
          channelType: channels.type,
        })
        .from(scheduledMessages)
        .innerJoin(channels, eq(channels.id, scheduledMessages.channelId))
        .where(
          and(
            eq(scheduledMessages.workspaceId, ctx.workspace.id),
            eq(scheduledMessages.authorId, ctx.actor.userId),
            // What is still to happen, and what tried and could not. A sent
            // message is in its channel; a cancelled one is gone.
            inArray(scheduledMessages.status, ['pending', 'sending', 'failed']),
          ),
        )
        .orderBy(asc(scheduledMessages.sendAt));

      return { items: rows };
    }),

  update: workspaceProcedure
    .meta({ permission: 'channel:post' })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        sendAt: z.coerce.date().optional(),
        body: z.string().trim().min(1).max(MESSAGE_BODY_MAX).optional(),
        mentions: z.array(mentionSchema).max(50).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (input.sendAt) assertSendWindow(input.sendAt);

      // A failed one is retried by rescheduling it: same row, new time.
      const [updated] = await ctx.db
        .update(scheduledMessages)
        .set({
          ...(input.sendAt
            ? { sendAt: input.sendAt, status: 'pending' as const, error: null }
            : {}),
          ...(input.body ? { body: input.body } : {}),
          ...(input.mentions ? { mentions: input.mentions } : {}),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(scheduledMessages.id, input.id),
            eq(scheduledMessages.workspaceId, ctx.workspace.id),
            eq(scheduledMessages.authorId, ctx.actor.userId),
            inArray(scheduledMessages.status, ['pending', 'failed']),
          ),
        )
        .returning(COLUMNS);

      // Not found, and also "already on its way": a message being sent this
      // second is not one that can still be edited.
      if (!updated) throw errors.notFound('scheduled message');
      if (input.sendAt) wakeAt(ctx, updated.sendAt);
      return updated;
    }),

  sendNow: workspaceProcedure
    .meta({ permission: 'channel:post' })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      // Marks it due; the server's timer posts it within seconds, through the
      // same path as any other scheduled message rather than a second one.
      const [updated] = await ctx.db
        .update(scheduledMessages)
        .set({ sendAt: new Date(), status: 'pending', error: null, updatedAt: new Date() })
        .where(
          and(
            eq(scheduledMessages.id, input.id),
            eq(scheduledMessages.workspaceId, ctx.workspace.id),
            eq(scheduledMessages.authorId, ctx.actor.userId),
            inArray(scheduledMessages.status, ['pending', 'failed']),
          ),
        )
        .returning(COLUMNS);
      if (!updated) throw errors.notFound('scheduled message');
      wakeAt(ctx, updated.sendAt);
      return updated;
    }),

  cancel: workspaceProcedure
    .meta({ permission: 'channel:post' })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      const [cancelled] = await ctx.db
        .update(scheduledMessages)
        .set({ status: 'cancelled', updatedAt: new Date() })
        .where(
          and(
            eq(scheduledMessages.id, input.id),
            eq(scheduledMessages.workspaceId, ctx.workspace.id),
            eq(scheduledMessages.authorId, ctx.actor.userId),
            inArray(scheduledMessages.status, ['pending', 'failed']),
          ),
        )
        .returning({ id: scheduledMessages.id });
      if (!cancelled) throw errors.notFound('scheduled message');
      return { id: cancelled.id };
    }),
});
