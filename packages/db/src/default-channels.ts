/**
 * The channel every workspace starts with, and the channels everyone is in.
 *
 * A workspace used to start empty: the creator landed in a shell with nowhere
 * to speak and no hint of where to start, and the first person invited joined
 * a workspace with no channel in common with anyone. Slack's answer is the
 * right one — every workspace has a #general that everybody is in — so a new
 * workspace gets one in the same transaction that creates it, and a new member
 * is put into every default channel in the transaction that admits them.
 *
 * Both helpers write tenant rows, so they need the new workspace's scope. They
 * set it themselves and put back whatever was there before, because a caller
 * may be in the middle of a request scoped to a *different* workspace (creating
 * a second workspace from inside the first) and must leave with its own scope
 * intact for whatever it does next.
 */

import { and, eq, isNull, sql } from 'drizzle-orm';

import type { Transaction } from './client.js';
import { channelMembers, channels, threads } from './schema/chat.js';
import { WORKSPACE_SCOPE_SETTING } from './scoped.js';

export const GENERAL_CHANNEL = {
  name: 'general',
  slug: 'general',
  topic: 'Announcements and anything the whole team should see',
  description: 'Everyone is in #general. Use it for things the whole workspace should read.',
} as const;

async function inScope<T>(tx: Transaction, workspaceId: string, fn: () => Promise<T>): Promise<T> {
  const [previous] = await tx.execute<{ scope: string | null }>(
    sql`select current_setting(${WORKSPACE_SCOPE_SETTING}, true) as scope`,
  );
  await tx.execute(sql`select set_config(${WORKSPACE_SCOPE_SETTING}, ${workspaceId}, true)`);
  const result = await fn();
  await tx.execute(
    sql`select set_config(${WORKSPACE_SCOPE_SETTING}, ${previous?.scope ?? ''}, true)`,
  );
  return result;
}

/**
 * Create #general in a brand-new workspace: the channel, its main timeline,
 * and the creator as its owner. Returns the channel id.
 */
export async function createGeneralChannel(
  tx: Transaction,
  input: { workspaceId: string; ownerId: string },
): Promise<string> {
  return inScope(tx, input.workspaceId, async () => {
    const [channel] = await tx
      .insert(channels)
      .values({
        workspaceId: input.workspaceId,
        type: 'public',
        name: GENERAL_CHANNEL.name,
        slug: GENERAL_CHANNEL.slug,
        topic: GENERAL_CHANNEL.topic,
        description: GENERAL_CHANNEL.description,
        isDefault: true,
        createdById: input.ownerId,
      })
      .returning({ id: channels.id });
    if (!channel) throw new Error('the #general insert returned no row');

    // The timeline is created with the channel, exactly as `channel.create`
    // does: a channel is never briefly a thing you cannot speak in.
    await tx.insert(threads).values({
      workspaceId: input.workspaceId,
      ownerType: 'channel',
      ownerChannelId: channel.id,
      createdById: input.ownerId,
    });

    await tx.insert(channelMembers).values({
      workspaceId: input.workspaceId,
      channelId: channel.id,
      userId: input.ownerId,
      role: 'owner',
    });

    return channel.id;
  });
}

/**
 * Put a person into every default channel of a workspace — the ones nobody is
 * meant to be outside of. Someone who left one and is admitted again is back
 * in it. Returns how many channels they are now in this way.
 */
export async function joinDefaultChannels(
  tx: Transaction,
  input: { workspaceId: string; userId: string },
): Promise<number> {
  return inScope(tx, input.workspaceId, async () => {
    const defaults = await tx
      .select({ id: channels.id })
      .from(channels)
      .where(
        and(
          eq(channels.workspaceId, input.workspaceId),
          eq(channels.isDefault, true),
          isNull(channels.archivedAt),
          isNull(channels.deletedAt),
        ),
      );
    if (defaults.length === 0) return 0;

    await tx
      .insert(channelMembers)
      .values(
        defaults.map((channel) => ({
          workspaceId: input.workspaceId,
          channelId: channel.id,
          userId: input.userId,
          role: 'member' as const,
        })),
      )
      .onConflictDoUpdate({
        target: [channelMembers.channelId, channelMembers.userId],
        set: { leftAt: null },
      });

    return defaults.length;
  });
}
