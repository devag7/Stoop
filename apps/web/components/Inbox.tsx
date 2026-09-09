'use client';

import { EmptyState } from '@/components/EmptyState';
import { useTopic } from '@/components/RealtimeProvider';
import { Skeleton } from '@/components/Skeleton';
import { Button } from '@/components/ui/Button';
import { useSession } from '@/lib/auth-client';
import { setActiveWorkspaceId, trpc } from '@/lib/trpc';
import { topics } from '@sprintwire/realtime';
import { cn } from '@sprintwire/ui';
import Link from 'next/link';
import { useEffect } from 'react';

/**
 * One list for everything that wants attention.
 *
 * Mentions, assignments and review requests read from one table in one order,
 * which is what makes this a unified inbox rather than three panels sharing a
 * page. The merge happened when the notification was written; nothing here
 * reconciles sources at render time.
 *
 * Arrivals come over the socket on the caller's own stream. The event says only
 * that something arrived — the contents are fetched through the procedure, where
 * membership is checked again. A payload rich enough to render would be a
 * payload that had to be trusted.
 */

/**
 * Which slice of the inbox to show. These three are exactly what
 * `inbox.list` already accepts — no view here implies a filter the procedure
 * cannot actually apply.
 */
export type InboxView = 'all' | 'unread' | 'archived';

const VIEW_TITLE: Record<InboxView, string> = {
  all: 'Inbox',
  unread: 'Unread',
  archived: 'Archived',
};

export function Inbox({
  workspaceSlug,
  view = 'all',
}: {
  workspaceSlug: string;
  view?: InboxView;
}) {
  const utils = trpc.useUtils();
  const { data: session } = useSession();

  const workspace = trpc.workspace.bySlug.useQuery({ slug: workspaceSlug });
  const workspaceId = workspace.data?.id;
  const ready = Boolean(workspaceId);

  useEffect(() => {
    setActiveWorkspaceId(workspaceId);
  }, [workspaceId]);

  const inbox = trpc.inbox.list.useQuery(
    {
      workspaceId,
      unreadOnly: view === 'unread',
      includeArchived: view === 'archived',
    },
    { enabled: ready },
  );

  const userId = session?.user?.id;
  useTopic(workspaceId && userId ? topics.user(workspaceId, userId) : undefined, () => {
    void utils.inbox.list.invalidate();
    void utils.inbox.unreadCount.invalidate();
  });

  const markAllRead = trpc.inbox.markAllRead.useMutation({
    onSettled: () => {
      void utils.inbox.list.invalidate();
      void utils.inbox.unreadCount.invalidate();
    },
  });

  if (workspace.isPending || inbox.isPending) {
    return (
      <Shell>
        <Skeleton className="h-9 w-40" />
        <Skeleton className="h-40 w-full" />
      </Shell>
    );
  }

  const items = inbox.data?.notifications ?? [];
  const unread = items.filter((item) => item.readAt === null).length;

  return (
    <Shell>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <p className="label-caps">Workspace</p>
          <h1 className="font-display font-semibold text-2xl text-primary tracking-tight">
            {VIEW_TITLE[view]}
            {unread > 0 ? (
              <span className="ml-2 rounded-full bg-accent px-2 py-0.5 align-middle font-mono text-on-accent text-xs">
                {unread}
              </span>
            ) : null}
          </h1>
        </div>
        {unread > 0 && workspaceId ? (
          <Button
            size="sm"
            disabled={markAllRead.isPending}
            onClick={() => markAllRead.mutate({ workspaceId })}
          >
            Mark all read
          </Button>
        ) : null}
      </header>

      {items.length === 0 ? (
        <EmptyState
          title={view === 'all' ? 'Nothing needs you' : `Nothing ${view}`}
          description="Mentions, assignments and review requests arrive here. An empty inbox is the normal state, not an error."
        />
      ) : (
        <ul aria-label="Notifications" className="flex flex-col gap-1">
          {items.map((item) => (
            <li key={item.id}>
              <NotificationRow
                workspaceId={workspaceId ?? ''}
                notification={item}
                workspaceSlug={workspaceSlug}
              />
            </li>
          ))}
        </ul>
      )}
    </Shell>
  );
}

interface NotificationRowProps {
  workspaceId: string;
  workspaceSlug: string;
  notification: {
    id: string;
    type: string;
    title: string;
    body: string | null;
    url: string | null;
    readAt: Date | null;
    createdAt: Date;
  };
}

function NotificationRow({ workspaceId, workspaceSlug, notification }: NotificationRowProps) {
  const utils = trpc.useUtils();
  const markRead = trpc.inbox.markRead.useMutation({
    onSettled: () => {
      void utils.inbox.list.invalidate();
      void utils.inbox.unreadCount.invalidate();
    },
  });

  const unread = notification.readAt === null;

  const body = (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="flex items-center gap-2">
        <span className="rounded bg-subtle px-1.5 py-0.5 font-mono text-2xs text-tertiary">
          {notification.type.replace('_', ' ')}
        </span>
        <span className="truncate font-medium text-primary">{notification.title}</span>
      </span>
      {notification.body ? (
        <span className="truncate text-secondary text-sm">{notification.body}</span>
      ) : null}
    </span>
  );

  return (
    <div
      className={cn(
        'flex items-start gap-3 rounded-lg border border-border-subtle px-4 py-3',
        unread ? 'bg-surface' : 'bg-subtle',
      )}
    >
      {/*
        An unread marker that is not only colour. Someone who cannot distinguish
        the two backgrounds still needs to know which of these they have seen.
      */}
      <span
        aria-hidden={!unread}
        aria-label={unread ? 'Unread' : undefined}
        className={cn(
          'mt-1.5 size-2 shrink-0 rounded-full',
          unread ? 'bg-accent' : 'bg-transparent',
        )}
      />

      {/*
        Linked when the notification knows where it points, and plain text when
        it does not. A link that goes nowhere is worse than no link: it teaches
        people the inbox is not worth clicking.
      */}
      {notification.url ? (
        <Link href={`/w/${workspaceSlug}${notification.url}`} className="flex min-w-0 flex-1">
          {body}
        </Link>
      ) : (
        body
      )}

      {unread ? (
        <button
          type="button"
          onClick={() => markRead.mutate({ workspaceId, id: notification.id })}
          className="shrink-0 text-link text-sm hover:underline"
        >
          Mark read
        </button>
      ) : null}
    </div>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-12">{children}</div>;
}
