'use client';

import { NewMessage } from '@/components/chat/NewMessage';
import { Avatar } from '@/components/ui/Avatar';
import { EmptyState } from '@/components/ui/EmptyState';
import { LoadFailed } from '@/components/ui/LoadFailed';
import { Page, PageBody, PageHeader, ROW } from '@/components/ui/Page';
import { ListSkeleton } from '@/components/ui/Skeleton';
import { relativeTime } from '@/lib/dates';
import { listState } from '@/lib/list-state';
import { trpc } from '@/lib/trpc';
import { ChatsCircle } from '@phosphor-icons/react';
import { cn } from '@stoop/ui';
import Link from 'next/link';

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

  const channels = trpc.channel.list.useQuery({ workspaceId }, { enabled });
  const direct = (channels.data?.channels ?? []).filter(
    (channel) => channel.type === 'dm' || channel.type === 'group_dm',
  );
  const state = listState(workspace, channels);

  return (
    <Page>
      <PageHeader
        actions={
          <span className="flex items-center gap-2 text-secondary text-sm">
            New message
            <NewMessage workspaceId={workspaceId} workspaceSlug={workspaceSlug} />
          </span>
        }
        icon={<ChatsCircle size={20} />}
        title="Direct messages"
      />
      <PageBody>
        {state.status === 'loading' ? (
          <ListSkeleton label="Loading conversations" lead="avatar" trailing />
        ) : state.status === 'error' ? (
          <LoadFailed error={state.error} onRetry={state.retry} what="your conversations" />
        ) : direct.length === 0 ? (
          <EmptyState
            icon={<ChatsCircle size={24} />}
            title="No conversations yet"
            description="Start one with the + above. A direct message is only visible to the people in it."
          />
        ) : (
          <ul aria-label="Direct messages">
            {direct.map((channel) => {
              const names = channel.participants.map((person) => person.name);
              const title =
                channel.name ?? (names.length > 0 ? names.join(', ') : 'Direct message');
              const unread = channel.hasUnread && !channel.isMuted;
              return (
                <li key={channel.id}>
                  <Link
                    className={cn(ROW, 'items-center py-2.5', unread && 'bg-selected')}
                    href={`/w/${workspaceSlug}/c/${channel.id}`}
                  >
                    <Avatar id={channel.participants[0]?.userId} name={title} size="md" />
                    <span
                      className={cn(
                        'min-w-0 flex-1 truncate text-message',
                        unread ? 'font-bold text-primary' : 'font-semibold text-primary',
                      )}
                    >
                      {title}
                    </span>
                    <span
                      className={cn(
                        'shrink-0 text-xs',
                        unread ? 'font-semibold text-primary' : 'text-tertiary',
                      )}
                    >
                      {channel.lastMessageAt
                        ? relativeTime(new Date(channel.lastMessageAt))
                        : 'No messages yet'}
                    </span>
                    {unread ? (
                      <span className="size-2 shrink-0 rounded-full bg-badge">
                        <span className="sr-only">Unread</span>
                      </span>
                    ) : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </PageBody>
    </Page>
  );
}
