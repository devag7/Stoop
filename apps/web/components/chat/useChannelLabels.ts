'use client';

import { trpc } from '@/lib/trpc';

/**
 * A channel's name as a person would say it: `#engineering`, or the other people
 * for a direct message (which has no name of its own — the constraint allows the
 * null precisely for these).
 *
 * One place, because every list that points at a conversation — scheduled
 * messages, drafts, threads — needs the same answer, and three copies of "how is
 * a DM named" is how one of them ends up calling it "Direct message".
 */
export function useChannelLabels(workspaceId: string | undefined, workspaceSlug: string) {
  const channels = trpc.channel.list.useQuery({ workspaceId }, { enabled: Boolean(workspaceId) });

  return function labelFor(channelId: string): { label: string; href: string } {
    const href = `/w/${workspaceSlug}/c/${channelId}`;
    const channel = channels.data?.channels.find((entry) => entry.id === channelId);
    if (!channel) return { label: 'A conversation', href };
    if (channel.type === 'dm' || channel.type === 'group_dm') {
      const names = channel.participants.map((person) => person.name);
      return { label: names.join(', ') || 'Direct message', href };
    }
    return { label: `#${channel.name ?? 'channel'}`, href };
  };
}
