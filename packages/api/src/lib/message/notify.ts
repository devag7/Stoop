import {
  and,
  channelMembers,
  eq,
  inArray,
  isNull,
  messages,
  ne,
  or,
  workItemAssignees,
} from '@sprintwire/db';
import type { WorkspaceContext } from '../../context.js';
import { notify } from '../activity.js';
import type { NotificationEntry } from '../activity.js';
import type { WriteTarget } from './thread.js';

/** Where a notification about a message in this conversation should open. */
export function conversationUrl(target: WriteTarget): string | undefined {
  if (target.channelId) {
    return target.rootMessageId
      ? `/c/${target.channelId}?thread=${target.rootMessageId}`
      : `/c/${target.channelId}`;
  }
  return target.workItemId ? `/i/${target.workItemId}` : undefined;
}

/**
 * Notify the people a message is for, other than anyone it already named.
 *
 * - A reply in a thread: its root's author and everyone who has replied.
 * - A direct message: the other people in the conversation, unless they muted
 *   it or asked to hear nothing from it.
 * - A comment on a task: the people assigned to it.
 *
 * Anyone already told by a mention is left out, so being named in a reply is
 * one notification, not two. Only paths that need a lookup make one, so an
 * ordinary channel message costs nothing extra.
 */
export async function notifyConversation(
  ctx: WorkspaceContext,
  target: WriteTarget,
  messageId: string,
  body: string,
  alreadyTold: Set<string>,
): Promise<void> {
  const url = conversationUrl(target);
  const preview = body.slice(0, 280);
  let recipients: string[] = [];
  let entry: Omit<NotificationEntry, 'userId'> | null = null;

  if (target.rootMessageId) {
    const rows = await ctx.db
      .select({ userId: messages.authorId })
      .from(messages)
      .where(
        and(
          eq(messages.workspaceId, ctx.workspace.id),
          isNull(messages.deletedAt),
          or(eq(messages.id, target.rootMessageId), eq(messages.threadId, target.threadId)),
        ),
      );
    recipients = rows.map((row) => row.userId).filter((id): id is string => Boolean(id));
    entry = {
      type: 'comment',
      entityType: 'message',
      entityId: messageId,
      title: 'New reply in a thread you are in',
      body: preview,
      ...(url ? { url } : {}),
    };
  } else if (
    target.channelId &&
    (target.channelType === 'dm' || target.channelType === 'group_dm')
  ) {
    const rows = await ctx.db
      .select({ userId: channelMembers.userId })
      .from(channelMembers)
      .where(
        and(
          eq(channelMembers.channelId, target.channelId),
          isNull(channelMembers.leftAt),
          eq(channelMembers.isMuted, false),
          ne(channelMembers.notificationLevel, 'none'),
        ),
      );
    recipients = rows.map((row) => row.userId);
    entry = {
      type: 'direct_message',
      entityType: 'message',
      entityId: messageId,
      title: 'New direct message',
      body: preview,
      ...(url ? { url } : {}),
    };
  } else if (target.workItemId) {
    const rows = await ctx.db
      .select({ userId: workItemAssignees.userId })
      .from(workItemAssignees)
      .where(eq(workItemAssignees.workItemId, target.workItemId));
    recipients = rows.map((row) => row.userId);
    entry = {
      type: 'comment',
      entityType: 'work_item',
      entityId: target.workItemId,
      title: 'New comment on a task assigned to you',
      body: preview,
      ...(url ? { url } : {}),
    };
  }

  let wanted = [...new Set(recipients)].filter(
    (id) => id !== ctx.actor.userId && !alreadyTold.has(id),
  );
  if (!entry || wanted.length === 0) return;

  // A reply in a channel honours "nothing from this channel reaches me", the
  // same as a mention does. Asked only when there is somebody to ask about.
  if (target.rootMessageId && target.channelId) {
    const silenced = await ctx.db
      .select({ userId: channelMembers.userId })
      .from(channelMembers)
      .where(
        and(
          eq(channelMembers.channelId, target.channelId),
          inArray(channelMembers.userId, wanted),
          eq(channelMembers.notificationLevel, 'none'),
          isNull(channelMembers.leftAt),
        ),
      );
    const quiet = new Set(silenced.map((row) => row.userId));
    wanted = wanted.filter((id) => !quiet.has(id));
    if (wanted.length === 0) return;
  }

  const shared = entry;
  await notify(
    ctx,
    wanted.map((userId) => ({ userId, ...shared })),
  );
}
