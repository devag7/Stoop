import { and, desc, eq, isNull, lt, messages, threads, users, workItems } from '@sprintwire/db';
import type { SQL } from '@sprintwire/db';
import { errors } from '@sprintwire/shared';
import type { WorkspaceContext } from '../../context.js';
import { readVisibleChannel } from '../channel-access.js';
import { attachmentsForMessages, linksForMessages, reactionsForMessages } from './enrich.js';

export const messageColumns = {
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

export interface WriteTarget {
  threadId: string;
  /** Null for a work item's thread, which has no channel. */
  channelId: string | null;
  /** Set when the thread belongs to a work item. */
  workItemId?: string;
  /** Set when this write is a reply, so the root's count can be bumped. */
  rootMessageId?: string;
  /** The channel's type, when this write goes to a channel's own timeline. */
  channelType?: string;
}

export async function resolveWriteTarget(
  ctx: WorkspaceContext,
  input: {
    channelId?: string;
    threadId?: string;
    replyToMessageId?: string;
    workItemId?: string;
  },
): Promise<WriteTarget> {
  // `channelThreadId` proves visibility itself, so checking here as well would
  // read the channel twice on the hottest write in the product.
  if (input.channelId) {
    const timeline = await channelTimeline(ctx, input.channelId);
    return {
      threadId: timeline.threadId,
      channelId: input.channelId,
      channelType: timeline.channelType,
    };
  }

  if (input.workItemId) {
    return {
      threadId: await workItemThreadId(ctx, input.workItemId),
      channelId: null,
      workItemId: input.workItemId,
    };
  }

  if (input.threadId) {
    const thread = await readThread(ctx, input.threadId);
    const owner = await ownerOfThread(ctx, thread);
    return {
      threadId: thread.id,
      channelId: owner.channelId,
      ...(owner.workItemId ? { workItemId: owner.workItemId } : {}),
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
export async function channelThreadId(ctx: WorkspaceContext, channelId: string): Promise<string> {
  return (await channelTimeline(ctx, channelId)).threadId;
}

/**
 * A channel's timeline thread and what kind of channel it is, from the one
 * visibility read — so telling a direct message from a channel costs nothing.
 */
export async function channelTimeline(
  ctx: WorkspaceContext,
  channelId: string,
): Promise<{ threadId: string; channelType: string }> {
  const channel = await readVisibleChannel(ctx, channelId);

  const [thread] = await ctx.db
    .select({ id: threads.id })
    .from(threads)
    .where(and(eq(threads.ownerChannelId, channelId), isNull(threads.deletedAt)))
    .limit(1);

  // Created with the channel, in the same transaction, so its absence is a
  // broken invariant rather than a missing feature.
  if (!thread) throw errors.internal(`channel ${channelId} has no timeline thread`);
  return { threadId: thread.id, channelType: channel.type };
}

/** A thread the caller may read, having proved it through its owning channel. */
export async function readableThreadId(ctx: WorkspaceContext, threadId: string): Promise<string> {
  const thread = await readThread(ctx, threadId);
  await ownerOfThread(ctx, thread);
  return thread.id;
}

export async function readThread(ctx: WorkspaceContext, threadId: string) {
  const [thread] = await ctx.db
    .select({
      id: threads.id,
      ownerType: threads.ownerType,
      ownerChannelId: threads.ownerChannelId,
      ownerMessageId: threads.ownerMessageId,
      ownerWorkItemId: threads.ownerWorkItemId,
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

export interface ThreadOwner {
  channelId: string | null;
  workItemId?: string;
}

/**
 * What a thread belongs to, with access proved on the way.
 *
 * The two owners differ in who decides access, which is the whole reason this
 * function exists rather than a column read. A channel thread is decided by
 * channel membership, which row-level security cannot see. A work item thread
 * is decided by the workspace, which row-level security already enforces — so
 * reaching the row at all is the proof.
 *
 * A reply thread is owned by a message rather than by either, so it walks one
 * step up. Skipping that walk is how a private channel's replies would become
 * readable by thread id alone.
 */
export async function ownerOfThread(
  ctx: WorkspaceContext,
  thread: {
    ownerType: string;
    ownerChannelId: string | null;
    ownerMessageId: string | null;
    ownerWorkItemId: string | null;
  },
): Promise<ThreadOwner> {
  if (thread.ownerChannelId) {
    await readVisibleChannel(ctx, thread.ownerChannelId);
    return { channelId: thread.ownerChannelId };
  }

  if (thread.ownerWorkItemId) {
    await readWorkItem(ctx, thread.ownerWorkItemId);
    return { channelId: null, workItemId: thread.ownerWorkItemId };
  }

  if (thread.ownerMessageId) {
    const root = await readVisibleMessage(ctx, thread.ownerMessageId);
    return {
      channelId: root.channelId,
      ...(root.channelId ? {} : { workItemId: await workItemForThread(ctx, root.threadId) }),
    };
  }

  // Document threads are reached through the document router, where the
  // document decides access.
  throw errors.notFound('thread');
}

/** The work item behind a thread, for a reply whose root has no channel. */
export async function workItemForThread(ctx: WorkspaceContext, threadId: string): Promise<string> {
  const [row] = await ctx.db
    .select({ ownerWorkItemId: threads.ownerWorkItemId })
    .from(threads)
    .where(and(eq(threads.workspaceId, ctx.workspace.id), eq(threads.id, threadId)))
    .limit(1);

  if (!row?.ownerWorkItemId) throw errors.notFound('thread');
  return row.ownerWorkItemId;
}

/**
 * A work item the caller may reach.
 *
 * Unlike a channel this needs no predicate of its own: a work item is visible
 * to the workspace, and row-level security has already scoped the query to it.
 */
export async function readWorkItem(ctx: WorkspaceContext, id: string) {
  const [item] = await ctx.db
    .select({
      id: workItems.id,
      projectId: workItems.projectId,
      title: workItems.title,
      sequence: workItems.sequence,
      stateId: workItems.stateId,
    })
    .from(workItems)
    .where(
      and(
        eq(workItems.workspaceId, ctx.workspace.id),
        eq(workItems.id, id),
        isNull(workItems.deletedAt),
      ),
    )
    .limit(1);

  if (!item) throw errors.notFound('work item');
  return item;
}

/**
 * The thread a work item owns — what other trackers call its comments.
 *
 * Created on first use rather than with the item, because most work items never
 * get a comment and a row per item would be a table the size of the tracker
 * holding nothing. A channel is the opposite case: it exists to be spoken in,
 * so its thread is created with it.
 */
export async function workItemThreadId(ctx: WorkspaceContext, workItemId: string): Promise<string> {
  await readWorkItem(ctx, workItemId);

  const [existing] = await ctx.db
    .select({ id: threads.id })
    .from(threads)
    .where(and(eq(threads.ownerWorkItemId, workItemId), isNull(threads.deletedAt)))
    .limit(1);

  if (existing) return existing.id;

  const [thread] = await ctx.db
    .insert(threads)
    .values({
      workspaceId: ctx.workspace.id,
      ownerType: 'work_item',
      ownerWorkItemId: workItemId,
      createdById: ctx.actor.userId,
    })
    .returning({ id: threads.id });

  if (!thread) throw errors.internal('thread insert returned no row');
  return thread.id;
}

/** A message the caller may read, proved through the channel that holds it. */
export async function readVisibleMessage(ctx: WorkspaceContext, id: string) {
  const [message] = await ctx.db
    .select({
      id: messages.id,
      threadId: messages.threadId,
      channelId: messages.channelId,
      authorId: messages.authorId,
      createdAt: messages.createdAt,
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

/** The reply thread a message roots, if anyone has written one. */
export async function existingReplyThread(
  ctx: WorkspaceContext,
  rootMessageId: string,
): Promise<string | null> {
  // Access is the root message's access, proved before looking for its thread.
  await readVisibleMessage(ctx, rootMessageId);

  const [thread] = await ctx.db
    .select({ id: threads.id })
    .from(threads)
    .where(
      and(
        eq(threads.workspaceId, ctx.workspace.id),
        eq(threads.ownerMessageId, rootMessageId),
        isNull(threads.deletedAt),
      ),
    )
    .limit(1);

  return thread?.id ?? null;
}

/** One page of a thread, with the chips and reactions that belong to it. */
export async function readThreadPage(
  ctx: WorkspaceContext,
  threadId: string,
  before: Date | undefined,
  limit: number,
) {
  const where: SQL[] = [
    eq(messages.workspaceId, ctx.workspace.id),
    eq(messages.threadId, threadId),
    isNull(messages.deletedAt),
  ];

  if (before) where.push(lt(messages.createdAt, before));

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
    .limit(limit);

  const ids = rows.map((row) => row.id);
  return {
    threadId: threadId as string | null,
    messages: rows,
    links: await linksForMessages(ctx, ids),
    reactions: await reactionsForMessages(ctx, ids),
    attachments: await attachmentsForMessages(ctx, ids),
  };
}
