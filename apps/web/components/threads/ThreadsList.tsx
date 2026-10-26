'use client';

import { useChannelLabels } from '@/components/chat/useChannelLabels';
import { Avatar } from '@/components/ui/Avatar';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/Skeleton';
import { relativeTime } from '@/lib/dates';
import { setActiveWorkspaceId, trpc } from '@/lib/trpc';
import Link from 'next/link';
import { useEffect } from 'react';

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

  useEffect(() => {
    setActiveWorkspaceId(workspaceId);
  }, [workspaceId]);

  const threads = trpc.thread.mine.useQuery({ workspaceId }, { enabled: Boolean(workspaceId) });
  const labelFor = useChannelLabels(workspaceId, workspaceSlug);
  const items = threads.data?.threads ?? [];

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-10">
      <header className="flex flex-col gap-0.5">
        <p className="label-caps">Workspace</p>
        <h1 className="font-display font-semibold text-2xl text-primary tracking-tight">Threads</h1>
      </header>

      {workspace.isPending || threads.isPending ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          title="No threads yet"
          description="Reply to a message — or have someone reply to yours — and the conversation shows up here, across every channel."
        />
      ) : (
        <ul className="flex flex-col gap-1.5">
          {items.map((thread) => {
            const { label } = labelFor(thread.channelId ?? '');
            const when = relativeTime(new Date(thread.lastReplyAt));
            return (
              <li key={thread.rootId}>
                <Link
                  className="flex items-start gap-3 rounded-lg border border-border-subtle bg-surface px-3.5 py-3 transition-colors duration-fast ease-out hover:bg-hover"
                  href={`/w/${workspaceSlug}/c/${thread.channelId}?thread=${thread.rootId}`}
                >
                  <Avatar
                    id={thread.authorId ?? undefined}
                    name={thread.authorName ?? 'Someone'}
                    size="lg"
                  />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex items-baseline gap-2">
                      <span className="font-bold text-primary text-sm">
                        {thread.authorName ?? 'Someone'}
                      </span>
                      <span className="text-tertiary text-xs">in {label}</span>
                    </span>
                    <p className="line-clamp-2 text-primary text-sm">{thread.body}</p>
                    <p className="text-secondary text-xs">
                      {thread.replyCount} {thread.replyCount === 1 ? 'reply' : 'replies'}
                      {thread.lastReplyAuthor ? ` · last from ${thread.lastReplyAuthor}` : ''} ·{' '}
                      {when}
                    </p>
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
