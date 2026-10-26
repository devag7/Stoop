'use client';

import { useTopic } from '@/components/realtime/RealtimeProvider';
import { Avatar } from '@/components/ui/Avatar';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/Skeleton';
import { useSession } from '@/lib/auth-client';
import { relativeTime } from '@/lib/dates';
import { setActiveWorkspaceId, trpc } from '@/lib/trpc';
import { topics } from '@sprintwire/realtime';
import { cn } from '@sprintwire/ui';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';

/**
 * Activity: everything that wants your attention, in one list.
 *
 * Mentions, direct messages, replies, reactions and assignments read from one
 * table in one order — the merge happened when each notification was written,
 * so nothing here reconciles sources at render time. The tabs narrow that one
 * list by kind; the sidebar's All / Unread / Archived choose which rows load.
 *
 * Arrivals come over the socket on the caller's own stream. The event only says
 * something arrived; the rows are read back through the procedure, where the
 * caller's access is checked again.
 */

export type InboxView = 'all' | 'unread' | 'archived';

const VIEW_TITLE: Record<InboxView, string> = {
  all: 'Activity',
  unread: 'Unread',
  archived: 'Archived',
};

type Tab = 'all' | 'mentions' | 'messages' | 'threads' | 'reactions' | 'assigned' | 'reminders';

const TABS: Array<{ id: Tab; label: string; types: string[] | null }> = [
  { id: 'all', label: 'All', types: null },
  { id: 'mentions', label: 'Mentions', types: ['mention'] },
  { id: 'messages', label: 'DMs', types: ['direct_message'] },
  { id: 'threads', label: 'Threads', types: ['comment'] },
  { id: 'reactions', label: 'Reactions', types: ['reaction'] },
  { id: 'assigned', label: 'Assigned', types: ['assignment', 'review_request', 'due_soon'] },
  { id: 'reminders', label: 'Reminders', types: ['reminder'] },
];

/** The small badge on the avatar, and the word beside the name. */
const KIND: Record<string, { label: string; glyph: string; tone: string }> = {
  mention: { label: 'Mention', glyph: '@', tone: 'bg-danger' },
  direct_message: { label: 'Direct message', glyph: '✉', tone: 'bg-link' },
  comment: { label: 'Reply', glyph: '↩', tone: 'bg-link' },
  reaction: { label: 'Reaction', glyph: '☺', tone: 'bg-warning' },
  assignment: { label: 'Assigned to you', glyph: '✓', tone: 'bg-success' },
  review_request: { label: 'Review request', glyph: '✓', tone: 'bg-success' },
  due_soon: { label: 'Due soon', glyph: '!', tone: 'bg-warning' },
  state_change: { label: 'Status changed', glyph: '•', tone: 'bg-tertiary' },
  invitation: { label: 'Invitation', glyph: '+', tone: 'bg-success' },
  reminder: { label: 'Reminder', glyph: '⏰', tone: 'bg-accent' },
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
  // The sidebar's Threads and Mentions links arrive with `?tab=`.
  const requestedTab = useSearchParams()?.get('tab') ?? null;
  const [tab, setTab] = useState<Tab>('all');

  useEffect(() => {
    const known = TABS.find((entry) => entry.id === requestedTab);
    setTab(known ? known.id : 'all');
  }, [requestedTab]);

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
      limit: 100,
    },
    { enabled: ready },
  );

  const userId = session?.user?.id;
  useTopic(workspaceId && userId ? topics.user(workspaceId, userId) : undefined, () => {
    void utils.inbox.list.cancel().then(() => utils.inbox.list.invalidate());
    void utils.inbox.unreadCount.cancel().then(() => utils.inbox.unreadCount.invalidate());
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
  const selected = TABS.find((entry) => entry.id === tab) ?? TABS[0];
  const shown = selected?.types
    ? items.filter((item) => selected.types?.includes(item.type))
    : items;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-[50px] shrink-0 items-center justify-between gap-3 border-border-subtle border-b px-5">
        <h1 className="flex items-center gap-2 font-black text-[15px] text-primary">
          {VIEW_TITLE[view]}
          {unread > 0 ? (
            <span className="rounded-full bg-danger px-1.5 py-px font-bold text-[11px] text-white">
              {unread}
            </span>
          ) : null}
        </h1>
        {unread > 0 && workspaceId ? (
          <button
            className="rounded-md px-2.5 py-1.5 text-secondary text-xs transition-colors duration-fast ease-out hover:bg-hover hover:text-primary disabled:opacity-50"
            disabled={markAllRead.isPending}
            onClick={() => markAllRead.mutate({ workspaceId })}
            type="button"
          >
            Mark all as read
          </button>
        ) : null}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <Shell>
          <div aria-label="Kinds of activity" className="flex flex-wrap gap-1" role="tablist">
            {TABS.map((entry) => (
              <button
                aria-selected={tab === entry.id}
                className={cn(
                  'rounded-full px-3 py-1 font-bold text-[13px] transition-colors duration-fast ease-out',
                  tab === entry.id
                    ? 'bg-accent text-on-accent'
                    : 'text-secondary hover:bg-hover hover:text-primary',
                )}
                key={entry.id}
                onClick={() => setTab(entry.id)}
                role="tab"
                type="button"
              >
                {entry.label}
              </button>
            ))}
          </div>

          {shown.length === 0 ? (
            <EmptyState
              title={
                tab === 'all' ? 'You are all caught up' : `No ${selected?.label.toLowerCase()}`
              }
              description="Mentions, direct messages, replies, reactions and assignments arrive here as they happen."
            />
          ) : (
            <ul
              aria-label="Notifications"
              className="flex flex-col overflow-hidden rounded-xl border border-border-subtle"
            >
              {shown.map((item) => (
                <li className="border-border-subtle border-b last:border-b-0" key={item.id}>
                  <ActivityRow
                    notification={item}
                    workspaceId={workspaceId ?? ''}
                    workspaceSlug={workspaceSlug}
                  />
                </li>
              ))}
            </ul>
          )}
        </Shell>
      </div>
    </div>
  );
}

interface ActivityRowProps {
  workspaceId: string;
  workspaceSlug: string;
  notification: {
    id: string;
    type: string;
    title: string;
    body: string | null;
    url: string | null;
    actorId: string | null;
    actorName: string | null;
    actorImage: string | null;
    readAt: Date | null;
    createdAt: Date;
  };
}

function ActivityRow({ workspaceId, workspaceSlug, notification }: ActivityRowProps) {
  const router = useRouter();
  const utils = trpc.useUtils();
  const markRead = trpc.inbox.markRead.useMutation({
    onSettled: () => {
      void utils.inbox.list.invalidate();
      void utils.inbox.unreadCount.invalidate();
    },
  });

  const unread = notification.readAt === null;
  const kind = KIND[notification.type] ?? {
    label: notification.type.replace('_', ' '),
    glyph: '•',
    tone: 'bg-tertiary',
  };
  const actor = notification.actorName ?? 'SprintWire';

  function open() {
    if (unread && workspaceId) markRead.mutate({ workspaceId, id: notification.id });
    if (notification.url) router.push(`/w/${workspaceSlug}${notification.url}`);
  }

  return (
    <div
      className={cn(
        'group flex items-start gap-3 px-4 py-3 transition-colors duration-fast ease-out hover:bg-hover',
        unread && 'bg-selected',
      )}
    >
      <button
        className="flex min-w-0 flex-1 items-start gap-3 text-left"
        onClick={open}
        type="button"
      >
        <span className="relative shrink-0">
          <Avatar
            id={notification.actorId}
            image={notification.actorImage}
            name={actor}
            size="lg"
          />
          <span
            aria-hidden="true"
            className={cn(
              'absolute -right-1 -bottom-1 flex size-4 items-center justify-center rounded-full',
              'border-2 border-surface font-bold text-[9px] text-white leading-none',
              kind.tone,
            )}
          >
            {kind.glyph}
          </span>
        </span>

        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="truncate font-black text-[15px] text-primary">{actor}</span>
            <span className="shrink-0 text-tertiary text-xs">{kind.label}</span>
            <span className="ml-auto shrink-0 text-[11px] text-tertiary">
              {relativeTime(new Date(notification.createdAt))}
            </span>
          </span>
          <span className="truncate text-secondary text-sm">{notification.title}</span>
          {notification.body ? (
            <span className="line-clamp-2 text-[15px] text-primary leading-snug">
              {notification.body}
            </span>
          ) : null}
        </span>
      </button>

      {/*
        An unread marker that is not only colour, and a way to clear one without
        opening it.
      */}
      {unread ? (
        <button
          aria-label="Mark as read"
          className="mt-2 flex size-4 shrink-0 items-center justify-center"
          onClick={() => workspaceId && markRead.mutate({ workspaceId, id: notification.id })}
          title="Mark as read"
          type="button"
        >
          <span className="size-2 rounded-full bg-link" />
        </button>
      ) : (
        <span aria-hidden="true" className="mt-2 size-4 shrink-0" />
      )}
    </div>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 px-4 py-5">{children}</div>;
}
