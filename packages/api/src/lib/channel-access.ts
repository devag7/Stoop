import { type SQL, and, channelMembers, channels, eq, isNull, or, sql } from '@sprintwire/db';
import { errors } from '@sprintwire/shared';

import type { WorkspaceContext } from '../context.js';

/**
 * Who may see a channel — the one access rule row-level security cannot answer.
 *
 * Every other read in the product is settled by the policy: scope a query to
 * the workspace and the rows it returns are the rows the caller may read. A
 * private channel sits *inside* that boundary. The policy scopes to the tenant,
 * a tenant is a team, and so it will hand a private channel to any member of
 * the workspace.
 *
 * This module is therefore the only place that decides it, and both the channel
 * router and the message router come through here. Two copies of a rule like
 * this is one copy that gets fixed and one that does not.
 */

/**
 * A public channel is visible to every member of the workspace. Private, dm and
 * group_dm are visible only to someone holding a live membership row.
 *
 * `leftAt` is the live-ness test. Leaving is recorded rather than deleted, so
 * the row survives as history and must not keep granting access.
 */
export function visibleTo(userId: string): SQL {
  const predicate = or(eq(channels.type, 'public'), memberOf(userId));
  if (!predicate) throw errors.internal('channel visibility predicate collapsed');
  return predicate;
}

/**
 * A live membership row for this caller, as a predicate on `channels`.
 *
 * Written as one `sql` fragment including its own parentheses rather than with
 * drizzle's `exists()` helper. `exists()` does not wrap a raw fragment, and
 * emits `exists select 1 …`, which Postgres rejects at parse time — invisible
 * to any test that inspects the generated SQL without running it.
 */
export function memberOf(userId: string): SQL {
  return sql`exists (
    select 1 from ${channelMembers}
    where ${channelMembers.channelId} = ${channels.id}
      and ${channelMembers.userId} = ${userId}
      and ${channelMembers.leftAt} is null
  )`;
}

/**
 * The caller's own state in a channel — their read position, their mention
 * count, and the three preferences they control.
 *
 * Selected through a LEFT JOIN rather than correlated subqueries, which
 * `channel_members_channel_user_uq` makes safe: unique on (channel_id,
 * user_id), so the join cannot multiply a channel into several rows. Every
 * column is nullable in the result because a public channel the caller has not
 * joined has no membership row at all, and that is a real state rather than a
 * missing one.
 */
export const membershipColumns = {
  lastReadAt: channelMembers.lastReadAt,
  unreadMentions: channelMembers.unreadMentionCount,
  notificationLevel: channelMembers.notificationLevel,
  isMuted: channelMembers.isMuted,
  isStarred: channelMembers.isStarred,
  memberRole: channelMembers.role,
};

/** The join `membershipColumns` needs: this caller's live row, or nothing. */
export function myMembership(userId: string): SQL {
  const predicate = and(
    eq(channelMembers.channelId, channels.id),
    eq(channelMembers.userId, userId),
    isNull(channelMembers.leftAt),
  );
  if (!predicate) throw errors.internal('membership join predicate collapsed');
  return predicate;
}

/**
 * Whether there is anything new here for the caller.
 *
 * Derived, not counted. A stored "unread messages" integer has to be
 * incremented on every send for every member and decremented on every read,
 * and the first missed path leaves a channel bold forever — which is exactly
 * how `unread_mention_count` came to be zeroed by `markRead` and incremented
 * by nothing. The comparison is free and cannot drift.
 *
 * Mentions are the opposite case and *are* counted: "three people said your
 * name" is not derivable from two timestamps.
 */
export function hasUnread(channel: {
  lastMessageAt: Date | null;
  lastReadAt: Date | null;
}): boolean {
  if (!channel.lastMessageAt) return false;
  if (!channel.lastReadAt) return true;
  return channel.lastMessageAt > channel.lastReadAt;
}

export const channelColumns = {
  id: channels.id,
  type: channels.type,
  name: channels.name,
  slug: channels.slug,
  topic: channels.topic,
  description: channels.description,
  projectId: channels.projectId,
  isDefault: channels.isDefault,
  lastMessageAt: channels.lastMessageAt,
  messageCount: channels.messageCount,
  archivedAt: channels.archivedAt,
  createdAt: channels.createdAt,
};

/**
 * Read one channel, or refuse to admit it exists.
 *
 * Every procedure that takes a channel id starts here. Taking that id straight
 * into a query is the mistake this exists to make hard: the policy would allow
 * it, and the caller would read a private channel they are not in.
 *
 * NOT_FOUND rather than FORBIDDEN, always. FORBIDDEN confirms the channel
 * exists, which turns any id into an oracle for the names of a workspace's
 * private conversations.
 */
export async function readVisibleChannel(ctx: WorkspaceContext, id: string) {
  const [channel] = await ctx.db
    .select(channelColumns)
    .from(channels)
    .where(
      and(
        eq(channels.workspaceId, ctx.workspace.id),
        eq(channels.id, id),
        isNull(channels.deletedAt),
        visibleTo(ctx.actor.userId),
      ),
    )
    .limit(1);

  if (!channel) throw errors.notFound('channel');
  return channel;
}

/**
 * Posting is a membership question, not a visibility one.
 *
 * A public channel is readable by the whole workspace, which is what makes it
 * public; speaking in it is joining it. Enforced as a check rather than an
 * implicit join, so a mutation never quietly adds the caller to a conversation
 * as a side effect of a different verb.
 */
export async function assertCanPost(ctx: WorkspaceContext, channelId: string): Promise<void> {
  const [membership] = await ctx.db
    .select({ id: channelMembers.id })
    .from(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, channelId),
        eq(channelMembers.userId, ctx.actor.userId),
        isNull(channelMembers.leftAt),
      ),
    )
    .limit(1);

  if (!membership) throw errors.conflict('Join the channel before posting in it.');
}
