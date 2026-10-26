'use client';

import { NewMessage } from '@/components/chat/NewMessage';
import { Avatar } from '@/components/ui/Avatar';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/Skeleton';
import { relativeTime } from '@/lib/dates';
import { setActiveWorkspaceId, trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import Link from 'next/link';
import { useEffect } from 'react';

/**
 * Every direct conversation, most recent first — the DMs section of the rail.
 *
 * Names and faces, when something last happened, and whether it is unread.
 * No message previews: a list anybody glancing at the screen can read is not
 * where somebody's private message should be quoted.
 */
export function DirectMessages({ workspaceSlug }: { workspaceSlug: string }) {
  const workspace = trpc.workspace.bySlug.useQuery({ slug: workspaceSlug });
  const workspaceId = workspace.data?.id;
  const enabled = Boolean(workspaceId);

  useEffect(() => {
    setActiveWorkspaceId(workspaceId);
  }, [workspaceId]);

  const channels = trpc.channel.list.useQuery({ workspaceId }, { enabled });
  const direct = (channels.data?.channels ?? []).filter(
    (channel) => channel.type === 'dm' || channel.type === 'group_dm',
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-[50px] shrink-0 items-center justify-between gap-3 border-border-subtle border-b px-5">
        <h1 className="font-black text-[15px] text-primary">Direct messages</h1>
        <span className="flex items-center gap-2 text-secondary text-xs">
          New message
          <NewMessage workspaceId={workspaceId} workspaceSlug={workspaceSlug} />
        </span>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-3 px-4 py-5">
          {workspace.isPending || channels.isPending ? (
            <Skeleton className="h-40 w-full" />
          ) : direct.length === 0 ? (
            <EmptyState
              title="No conversations yet"
              description="Start one with the + above. A direct message is only visible to the people in it."
            />
          ) : (
            <ul
              aria-label="Direct messages"
              className="flex flex-col overflow-hidden rounded-xl border border-border-subtle"
            >
              {direct.map((channel) => {
                const names = channel.participants.map((person) => person.name);
                const title =
                  channel.name ?? (names.length > 0 ? names.join(', ') : 'Direct message');
                const unread = channel.hasUnread && !channel.isMuted;
                return (
                  <li className="border-border-subtle border-b last:border-b-0" key={channel.id}>
                    <Link
                      className={cn(
                        'flex items-center gap-3 px-4 py-3 transition-colors duration-fast ease-out hover:bg-hover',
                        unread && 'bg-selected',
                      )}
                      href={`/w/${workspaceSlug}/c/${channel.id}`}
                    >
                      <Avatar id={channel.participants[0]?.userId} name={title} size="lg" />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span
                          className={cn(
                            'truncate text-[15px] text-primary',
                            unread ? 'font-black' : 'font-bold',
                          )}
                        >
                          {title}
                        </span>
                        <span className="truncate text-tertiary text-xs">
                          {channel.lastMessageAt
                            ? `Last message ${relativeTime(new Date(channel.lastMessageAt))}`
                            : 'No messages yet'}
                        </span>
                      </span>
                      {unread ? (
                        <span
                          aria-label="Unread"
                          className="size-2 shrink-0 rounded-full bg-badge"
                        />
                      ) : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
