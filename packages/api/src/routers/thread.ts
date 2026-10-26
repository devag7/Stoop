import { and, channels, desc, eq, isNull, messages, or, sql, threads, users } from '@sprintwire/db';
import { z } from 'zod';

import { visibleTo } from '../lib/channel-access.js';
import { router, workspaceProcedure } from '../trpc.js';

/**
 * Reply threads, as a person lives in them.
 *
 * A thread is not a separate kind of thing — it is the messages replying to one
 * message — so there is no table to list. What is missing from the channel view
 * is the *across-channels* answer: which conversations am I part of, and where is
 * the latest? That is this, and it is the whole of Slack's "Threads" view.
 *
 * "Part of" means you started it or replied to it. There is no per-thread read
 * state to show a badge from, so each row says how many replies there are and who
 * wrote the last one, which is what lets you tell at a glance whether it moved.
 *
 * Access is the channel's rule, as everywhere: a thread in a private channel you
 * are not in does not exist here, however many times you once replied.
 */

const uuid = z.string().uuid();

const asDate = (value: unknown): Date => (value instanceof Date ? value : new Date(String(value)));

export const threadRouter = router({
  mine: workspaceProcedure
    .meta({ permission: 'channel:read' })
    .input(
      z
        .object({
          workspaceId: uuid.optional(),
          limit: z.number().int().min(1).max(100).default(30),
        })
        .default({ limit: 30 }),
    )
    .query(async ({ ctx, input }) => {
      const me = ctx.actor.userId;
      const lastReplyAt = sql<Date>`(
        select max(r.created_at) from messages r
         where r.thread_id = ${threads.id} and r.deleted_at is null
      )`.mapWith(asDate);
      const lastReplyAuthor = sql<string | null>`(
        select u.name from messages r join users u on u.id = r.author_id
         where r.thread_id = ${threads.id} and r.deleted_at is null
         order by r.created_at desc limit 1
      )`;

      const rows = await ctx.db
        .select({
          rootId: messages.id,
          channelId: messages.channelId,
          channelName: channels.name,
          channelType: channels.type,
          body: messages.body,
          authorId: messages.authorId,
          authorName: users.name,
          replyCount: messages.replyCount,
          createdAt: messages.createdAt,
          lastReplyAt,
          lastReplyAuthor,
        })
        .from(threads)
        .innerJoin(messages, eq(messages.id, threads.ownerMessageId))
        .innerJoin(channels, eq(channels.id, messages.channelId))
        .leftJoin(users, eq(users.id, messages.authorId))
        .where(
          and(
            eq(threads.workspaceId, ctx.workspace.id),
            eq(threads.ownerType, 'message'),
            isNull(messages.deletedAt),
            isNull(channels.deletedAt),
            visibleTo(me),
            // Started it, or replied to it.
            or(
              eq(messages.authorId, me),
              sql`exists (
                select 1 from messages mine
                 where mine.thread_id = ${threads.id}
                   and mine.author_id = ${me}
                   and mine.deleted_at is null
              )`,
            ),
          ),
        )
        .orderBy(desc(lastReplyAt))
        .limit(input.limit);

      return { threads: rows };
    }),
});
