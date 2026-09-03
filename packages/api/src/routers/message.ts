import {
  type SQL,
  and,
  asc,
  channelMembers,
  channels,
  desc,
  eq,
  isNull,
  lt,
  messages,
  reactions,
  sql,
  threads,
  users,
} from '@sprintwire/db';
import { topics } from '@sprintwire/realtime';
import { agentCan, can, errors } from '@sprintwire/shared';
import { z } from 'zod';

import type { WorkspaceContext } from '../context.js';
import { notify } from '../lib/activity.js';
import { assertCanPost, readVisibleChannel } from '../lib/channel-access.js';
import { router, workspaceProcedure } from '../trpc.js';

/**
 * Messages — every utterance in the product.
 *
 * There is one of these tables, not one per surface. A chat message and what
 * another tracker would call a work item comment are the same row shape in the
 * same table, discriminated only by which thread they belong to. That is the
 * claim the product is built on, so the temptation to add a second, simpler
 * path for "just comments" is the thing to refuse.
 *
 * ## Every write resolves a thread first
 *
 * A message's only parent is a thread. Posting to a channel means posting to
 * the thread that channel owns; replying to a message means posting to the
 * thread that message roots, which is created on the first reply because most
 * messages never get one. `channelId` is denormalised onto the row so reading a
 * channel timeline never joins — it is the hot read in the product.
 *
 * ## Access is decided in one place
 *
 * Nothing here queries `channels` directly. `readVisibleChannel` answers who may
 * see a channel and `assertCanPost` answers who may speak in it, both in
 * `lib/channel-access.ts`, because a second copy of that rule is the copy that
 * does not get fixed.
 */

const uuid = z.string().uuid();

const mentionSchema = z.object({
  type: z.enum(['user', 'team', 'channel', 'work_item', 'document', 'everyone']),
  id: uuid.optional(),
  offset: z.number().int().nonnegative().optional(),
  length: z.number().int().nonnegative().optional(),
});

const messageColumns = {
  id: messages.id,
  threadId: messages.threadId,
  channelId: messages.channelId,
  kind: messages.kind,
  authorId: messages.authorId,
  body: messages.body,
  bodyRich: messages.bodyRich,
  mentions: messages.mentions,
  metadata: messages.metadata,
  editedAt: messages.editedAt,
  pinnedAt: messages.pinnedAt,
  replyCount: messages.replyCount,
  createdAt: messages.createdAt,
};

export const messageRouter = router({
  list: workspaceProcedure
    .meta({
      permission: 'channel:read',
      ai: {
        expose: true,
        description:
          'Read a conversation, newest first. Pass a channelId for its main timeline or a threadId for one reply thread. Use `before` with the oldest createdAt you have to page backwards.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(
      z
        .object({
          workspaceId: uuid.optional(),
          channelId: uuid.optional(),
          threadId: uuid.optional(),
          before: z.coerce.date().optional(),
          limit: z.number().int().min(1).max(100).default(50),
        })
        // One or the other, never both and never neither: two sources would
        // need a rule for which wins, and the caller already knows which they
        // meant.
        .refine(
          (value) => Boolean(value.channelId) !== Boolean(value.threadId),
          'pass exactly one of channelId or threadId',
        ),
    )
    .query(async ({ ctx, input }) => {
      const threadId = input.channelId
        ? await channelThreadId(ctx, input.channelId)
        : await readableThreadId(ctx, input.threadId as string);

      const where: SQL[] = [
        eq(messages.workspaceId, ctx.workspace.id),
        eq(messages.threadId, threadId),
        isNull(messages.deletedAt),
      ];

      if (input.before) where.push(lt(messages.createdAt, input.before));

      const rows = await ctx.db
        .select({
          ...messageColumns,
          authorName: users.name,
          authorImage: users.image,
        })
        .from(messages)
        .leftJoin(users, eq(users.id, messages.authorId))
        .where(and(...where))
        .orderBy(desc(messages.createdAt), desc(messages.id))
        .limit(input.limit);

      return { threadId, messages: rows };
    }),

  send: workspaceProcedure
    .meta({
      permission: 'channel:post',
      ai: {
        expose: true,
        description:
          'Post a message to a channel timeline or to a reply thread. Mentions are passed already resolved, so the inbox never has to re-parse a body.',
        mutation: true,
        risk: 'medium',
      },
    })
    .input(
      z
        .object({
          workspaceId: uuid.optional(),
          channelId: uuid.optional(),
          threadId: uuid.optional(),
          /** Replying to a message creates that message's thread if it has none. */
          replyToMessageId: uuid.optional(),
          body: z.string().trim().min(1).max(10_000),
          bodyRich: z.record(z.string(), z.unknown()).optional(),
          mentions: z.array(mentionSchema).max(50).default([]),
        })
        .refine(
          (value) =>
            [value.channelId, value.threadId, value.replyToMessageId].filter(Boolean).length === 1,
          'pass exactly one of channelId, threadId or replyToMessageId',
        ),
    )
    .mutation(async ({ ctx, input }) => {
      const target = await resolveWriteTarget(ctx, input);
      await assertCanPost(ctx, target.channelId);

      const [created] = await ctx.db
        .insert(messages)
        .values({
          workspaceId: ctx.workspace.id,
          threadId: target.threadId,
          channelId: target.channelId,
          authorId: ctx.actor.userId,
          body: input.body,
          ...(input.bodyRich ? { bodyRich: input.bodyRich } : {}),
          mentions: input.mentions,
        })
        .returning(messageColumns);

      if (!created) throw errors.internal('message insert returned no row');

      const now = created.createdAt ?? new Date();

      // Counters, kept on the row rather than counted on read. A channel list
      // orders by last activity, and ordering by a subquery over every message
      // in the workspace is the query that stops working at the size where it
      // matters.
      await ctx.db
        .update(threads)
        .set({
          messageCount: sql`${threads.messageCount} + 1`,
          lastMessageAt: now,
        })
        .where(eq(threads.id, target.threadId));

      await ctx.db
        .update(channels)
        .set({
          messageCount: sql`${channels.messageCount} + 1`,
          lastMessageAt: now,
        })
        .where(eq(channels.id, target.channelId));

      if (target.rootMessageId) {
        await ctx.db
          .update(messages)
          .set({ replyCount: sql`${messages.replyCount} + 1` })
          .where(eq(messages.id, target.rootMessageId));
      }

      // A mention is a notification, not a new mechanism. `notify` drops the
      // author's own and de-duplicates, so mentioning someone twice in one
      // message reaches them once.
      const mentioned = input.mentions
        .filter((mention) => mention.type === 'user' && mention.id)
        .map((mention) => mention.id as string);

      if (mentioned.length > 0) {
        await notify(
          ctx,
          mentioned.map((userId) => ({
            userId,
            type: 'mention' as const,
            entityType: 'message' as const,
            entityId: created.id,
            title: 'You were mentioned',
            body: input.body.slice(0, 280),
          })),
        );
      }

      ctx.emit({
        topic: topics.channel(ctx.workspace.id, target.channelId),
        type: 'message.created',
        // Thin on purpose. It travels to sockets whose access may have changed a
        // moment ago; the client reads the message back through a procedure,
        // where visibility is checked again.
        payload: {
          id: created.id,
          threadId: target.threadId,
          channelId: target.channelId,
          authorId: ctx.actor.userId,
        },
      });

      return created;
    }),

  edit: workspaceProcedure
    .meta({
      permission: 'channel:post',
      ai: {
        expose: true,
        description: 'Edit your own message. Editing someone else’s is not possible at any role.',
        mutation: true,
        risk: 'medium',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        body: z.string().trim().min(1).max(10_000),
        bodyRich: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const message = await readVisibleMessage(ctx, input.id);

      // Deliberately not a permission an admin can hold. Deleting someone's
      // message is moderation; rewriting one is putting words in their mouth,
      // and the audit trail cannot tell the difference afterwards.
      if (message.authorId !== ctx.actor.userId) {
        throw errors.forbidden('edit someone else’s message');
      }

      const [updated] = await ctx.db
        .update(messages)
        .set({
          body: input.body,
          ...(input.bodyRich ? { bodyRich: input.bodyRich } : {}),
          editedAt: new Date(),
        })
        .where(eq(messages.id, input.id))
        .returning(messageColumns);

      if (!updated) throw errors.internal('message update returned no row');

      if (message.channelId) {
        ctx.emit({
          topic: topics.channel(ctx.workspace.id, message.channelId),
          type: 'message.edited',
          payload: { id: input.id, threadId: message.threadId },
        });
      }

      return updated;
    }),

  remove: workspaceProcedure
    .meta({
      permission: 'message:delete_own',
      ai: {
        expose: false,
        description: 'Delete a message.',
        mutation: true,
        risk: 'destructive',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      const message = await readVisibleMessage(ctx, input.id);

      // `message:delete_own` got the caller this far. Deleting someone else's
      // is a second, higher permission, checked here because the choke point
      // can only check one per procedure and the answer depends on the row.
      //
      // Split by actor kind the same way the choke point does. An agent acts on
      // a person's behalf and is bounded more tightly than they are, so asking
      // `can` for both would silently hand an agent a moderation power its own
      // grant withholds.
      const mayDeleteAny =
        ctx.actor.kind === 'agent'
          ? agentCan(ctx.role, 'message:delete_any')
          : can(ctx.role, 'message:delete_any');

      if (message.authorId !== ctx.actor.userId && !mayDeleteAny) {
        throw errors.forbidden('delete someone else’s message');
      }

      await ctx.db.update(messages).set({ deletedAt: new Date() }).where(eq(messages.id, input.id));

      // The counters are not decremented. They order and badge a conversation,
      // and a tombstone still occupies a place in it — a channel whose count
      // walked backwards every time somebody tidied up would reorder itself for
      // everyone.
      if (message.channelId) {
        ctx.emit({
          topic: topics.channel(ctx.workspace.id, message.channelId),
          type: 'message.deleted',
          payload: { id: input.id, threadId: message.threadId },
        });
      }

      return { id: input.id, deleted: true };
    }),

  react: workspaceProcedure
    .meta({
      permission: 'channel:post',
      ai: {
        expose: true,
        description:
          'Toggle an emoji reaction on a message. Reacting twice with the same emoji removes it.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        /** Shortcode without colons, e.g. `thumbsup`. */
        emoji: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .regex(/^[a-z0-9_+-]+$/, 'a shortcode looks like `thumbsup`'),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const message = await readVisibleMessage(ctx, input.id);

      const [existing] = await ctx.db
        .select({ id: reactions.id })
        .from(reactions)
        .where(
          and(
            eq(reactions.messageId, input.id),
            eq(reactions.userId, ctx.actor.userId),
            eq(reactions.emoji, input.emoji),
          ),
        )
        .limit(1);

      // A toggle rather than separate add and remove verbs: the UI has one
      // affordance, and two procedures would let a double click insert a row
      // the unique index then refuses.
      if (existing) {
        await ctx.db.delete(reactions).where(eq(reactions.id, existing.id));
      } else {
        await ctx.db.insert(reactions).values({
          workspaceId: ctx.workspace.id,
          messageId: input.id,
          userId: ctx.actor.userId,
          emoji: input.emoji,
        });
      }

      if (message.channelId) {
        ctx.emit({
          topic: topics.channel(ctx.workspace.id, message.channelId),
          type: 'message.reacted',
          payload: { id: input.id, emoji: input.emoji, added: !existing },
        });
      }

      return { id: input.id, emoji: input.emoji, added: !existing };
    }),

  reactions: workspaceProcedure
    .meta({
      permission: 'channel:read',
      ai: { expose: false, description: 'Reactions on a message.', mutation: false, risk: 'low' },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .query(async ({ ctx, input }) => {
      await readVisibleMessage(ctx, input.id);

      const rows = await ctx.db
        .select({ emoji: reactions.emoji, userId: reactions.userId })
        .from(reactions)
        .where(eq(reactions.messageId, input.id))
        .orderBy(asc(reactions.createdAt));

      return { reactions: rows };
    }),

  markRead: workspaceProcedure
    .meta({
      permission: 'channel:read',
      ai: {
        expose: false,
        description: 'Mark a channel read up to now.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), channelId: uuid, messageId: uuid.optional() }))
    .mutation(async ({ ctx, input }) => {
      await readVisibleChannel(ctx, input.channelId);

      // Scoped to the caller's own row, and there is no procedure taking a user
      // id — no shape of call could mark someone else's channel read.
      const updated = await ctx.db
        .update(channelMembers)
        .set({
          lastReadAt: new Date(),
          ...(input.messageId ? { lastReadMessageId: input.messageId } : {}),
          unreadMentionCount: 0,
        })
        .where(
          and(
            eq(channelMembers.channelId, input.channelId),
            eq(channelMembers.userId, ctx.actor.userId),
            isNull(channelMembers.leftAt),
          ),
        )
        .returning({ id: channelMembers.id });

      return { channelId: input.channelId, read: updated.length > 0 };
    }),
});

/* -------------------------------------------------------------------------- */
/*  Resolving what a write is actually writing to                              */
/* -------------------------------------------------------------------------- */

interface WriteTarget {
  threadId: string;
  channelId: string;
  /** Set when this write is a reply, so the root's count can be bumped. */
  rootMessageId?: string;
}

async function resolveWriteTarget(
  ctx: WorkspaceContext,
  input: { channelId?: string; threadId?: string; replyToMessageId?: string },
): Promise<WriteTarget> {
  // `channelThreadId` proves visibility itself, so checking here as well would
  // read the channel twice on the hottest write in the product.
  if (input.channelId) {
    return { threadId: await channelThreadId(ctx, input.channelId), channelId: input.channelId };
  }

  if (input.threadId) {
    const thread = await readThread(ctx, input.threadId);
    const channelId = await channelForThread(ctx, thread);
    return {
      threadId: thread.id,
      channelId,
      ...(thread.ownerMessageId ? { rootMessageId: thread.ownerMessageId } : {}),
    };
  }

  const rootId = input.replyToMessageId as string;
  const root = await readVisibleMessage(ctx, rootId);
  if (!root.channelId) throw errors.notFound('message');

  // Most messages never get a reply, so the thread is created on the first one
  // rather than for every message ever sent.
  const [existing] = await ctx.db
    .select({ id: threads.id })
    .from(threads)
    .where(and(eq(threads.ownerMessageId, rootId), isNull(threads.deletedAt)))
    .limit(1);

  if (existing) {
    return { threadId: existing.id, channelId: root.channelId, rootMessageId: rootId };
  }

  const [thread] = await ctx.db
    .insert(threads)
    .values({
      workspaceId: ctx.workspace.id,
      ownerType: 'message',
      ownerMessageId: rootId,
      createdById: ctx.actor.userId,
    })
    .returning({ id: threads.id });

  if (!thread) throw errors.internal('thread insert returned no row');
  return { threadId: thread.id, channelId: root.channelId, rootMessageId: rootId };
}

/** The thread a channel owns — its main timeline. */
async function channelThreadId(ctx: WorkspaceContext, channelId: string): Promise<string> {
  await readVisibleChannel(ctx, channelId);

  const [thread] = await ctx.db
    .select({ id: threads.id })
    .from(threads)
    .where(and(eq(threads.ownerChannelId, channelId), isNull(threads.deletedAt)))
    .limit(1);

  // Created with the channel, in the same transaction, so its absence is a
  // broken invariant rather than a missing feature.
  if (!thread) throw errors.internal(`channel ${channelId} has no timeline thread`);
  return thread.id;
}

/** A thread the caller may read, having proved it through its owning channel. */
async function readableThreadId(ctx: WorkspaceContext, threadId: string): Promise<string> {
  const thread = await readThread(ctx, threadId);
  await channelForThread(ctx, thread);
  return thread.id;
}

async function readThread(ctx: WorkspaceContext, threadId: string) {
  const [thread] = await ctx.db
    .select({
      id: threads.id,
      ownerType: threads.ownerType,
      ownerChannelId: threads.ownerChannelId,
      ownerMessageId: threads.ownerMessageId,
    })
    .from(threads)
    .where(
      and(
        eq(threads.workspaceId, ctx.workspace.id),
        eq(threads.id, threadId),
        isNull(threads.deletedAt),
      ),
    )
    .limit(1);

  if (!thread) throw errors.notFound('thread');
  return thread;
}

/**
 * The channel a thread ultimately belongs to, with visibility proved on the way.
 *
 * A reply thread is owned by a message, not by a channel, so the check has to
 * walk one step up. Skipping that walk is how a private channel's replies would
 * become readable by thread id alone.
 */
async function channelForThread(
  ctx: WorkspaceContext,
  thread: { ownerType: string; ownerChannelId: string | null; ownerMessageId: string | null },
): Promise<string> {
  if (thread.ownerChannelId) {
    await readVisibleChannel(ctx, thread.ownerChannelId);
    return thread.ownerChannelId;
  }

  if (thread.ownerMessageId) {
    const root = await readVisibleMessage(ctx, thread.ownerMessageId);
    if (!root.channelId) throw errors.notFound('thread');
    return root.channelId;
  }

  // Work item and document threads are reachable through their own routers,
  // where the owning entity decides access. Refusing here keeps this router's
  // access story to one sentence.
  throw errors.notFound('thread');
}

/** A message the caller may read, proved through the channel that holds it. */
async function readVisibleMessage(ctx: WorkspaceContext, id: string) {
  const [message] = await ctx.db
    .select({
      id: messages.id,
      threadId: messages.threadId,
      channelId: messages.channelId,
      authorId: messages.authorId,
    })
    .from(messages)
    .where(
      and(
        eq(messages.workspaceId, ctx.workspace.id),
        eq(messages.id, id),
        isNull(messages.deletedAt),
      ),
    )
    .limit(1);

  if (!message) throw errors.notFound('message');

  // The row was reachable because row-level security scopes to the workspace.
  // That is not the question — the question is whether the caller is in the
  // conversation, and only the channel can answer it.
  if (message.channelId) await readVisibleChannel(ctx, message.channelId);
  return message;
}
