'use client';

import { useChannelLabels } from '@/components/chat/useChannelLabels';
import { Avatar } from '@/components/ui/Avatar';
import { EmptyState } from '@/components/ui/EmptyState';
import { LoadFailed } from '@/components/ui/LoadFailed';
import { Page, PageBody, PageHeader, ROW } from '@/components/ui/Page';
import { ListSkeleton } from '@/components/ui/Skeleton';
import { relativeTime } from '@/lib/dates';
import { listState } from '@/lib/list-state';
import { trpc } from '@/lib/trpc';
import { ChatCircleText } from '@phosphor-icons/react';
import Link from 'next/link';

/**
 * Every thread you are part of, most recently active first.
 *
 * "Part of" is started it or replied to it. There is no per-thread read state to
 * hang a badge on, so each row says how many replies there are and who wrote the
 * last — enough to tell at a glance whether it moved since you looked. Opening a
 * row opens the channel with that thread already beside the timeline.
 */
export function ThreadsList({ workspaceSlug }: { workspaceSlug: string }) {
  const workspace = trpc.workspace.bySlug.useQuery({ slug: workspaceSlug });
  const workspaceId = workspace.data?.id;

  const threads = trpc.thread.mine.useQuery({ workspaceId }, { enabled: Boolean(workspaceId) });
  const labelFor = useChannelLabels(workspaceId, workspaceSlug);
  const items = threads.data?.threads ?? [];
  const state = listState(workspace, threads);

  return (
    <Page>
      <PageHeader
        icon={<ChatCircleText size={20} />}
        subtitle={items.length > 0 ? `${items.length} you are part of` : undefined}
        title="Threads"
      />
      <PageBody>
        {state.status === 'loading' ? (
          <ListSkeleton label="Loading threads" lead="avatar" lines={2} />
        ) : state.status === 'error' ? (
          <LoadFailed error={state.error} onRetry={state.retry} what="your threads" />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<ChatCircleText size={24} />}
            title="No threads yet"
            description="Reply to a message, or have someone reply to yours, and the conversation shows up here across every channel."
          />
        ) : (
          <ul>
            {items.map((thread) => {
              const { label } = labelFor(thread.channelId ?? '');
              const when = relativeTime(new Date(thread.lastReplyAt));
              return (
                <li key={thread.rootId}>
                  <Link
                    className={ROW}
                    href={`/w/${workspaceSlug}/c/${thread.channelId}?thread=${thread.rootId}`}
                  >
                    <Avatar
                      id={thread.authorId ?? undefined}
                      name={thread.authorName ?? 'Someone'}
                      size="lg"
                    />
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="flex items-baseline gap-2">
                        <span className="font-bold text-message text-primary">
                          {thread.authorName ?? 'Someone'}
                        </span>
                        <span className="text-secondary text-sm">in {label}</span>
                        <span className="ml-auto shrink-0 text-tertiary text-xs">{when}</span>
                      </span>
                      <p className="line-clamp-2 text-message text-primary leading-message">
                        {thread.body}
                      </p>
                      <p className="mt-1 flex items-center gap-1.5 font-semibold text-link text-sm">
                        {thread.replyCount} {thread.replyCount === 1 ? 'reply' : 'replies'}
                        {thread.lastReplyAuthor ? (
                          <span className="font-normal text-secondary">
                            · last from {thread.lastReplyAuthor}
                          </span>
                        ) : null}
                      </p>
                    </div>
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
