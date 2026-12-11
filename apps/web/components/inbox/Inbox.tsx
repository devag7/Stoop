'use client';

import { useTopic } from '@/components/realtime/RealtimeProvider';
import { Mark } from '@/components/shell/Mark';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Page, PageBody, PageHeader, PageTab, ROW } from '@/components/ui/Page';
import { ChannelSkeleton } from '@/components/ui/Skeleton';
import { useSession } from '@/lib/auth-client';
import { withGlyphs } from '@/lib/chat/emoji';
import { relativeTime } from '@/lib/dates';
import { ENTER } from '@/lib/motion';
import { trpc } from '@/lib/trpc';
import {
  Alarm,
  ArrowBendUpLeft,
  At,
  Bell,
  EnvelopeSimple,
  type Icon,
  Plus,
  Smiley,
} from '@phosphor-icons/react';
import { topics } from '@stoop/realtime';
import { cn } from '@stoop/ui';
import { AnimatePresence, m } from 'motion/react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';

/**
 * Activity: everything that wants your attention, in one list.
 *
 * Mentions, direct messages, replies, reactions and reminders read from one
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

type Tab = 'all' | 'mentions' | 'messages' | 'threads' | 'reactions' | 'reminders';

const TABS: Array<{ id: Tab; label: string; types: string[] | null }> = [
  { id: 'all', label: 'All', types: null },
  { id: 'mentions', label: 'Mentions', types: ['mention'] },
  { id: 'messages', label: 'DMs', types: ['direct_message'] },
  { id: 'threads', label: 'Threads', types: ['comment'] },
  { id: 'reactions', label: 'Reactions', types: ['reaction'] },
  { id: 'reminders', label: 'Reminders', types: ['reminder'] },
];

/** The small badge on the avatar, and the word beside the name. */
const KIND: Record<string, { label: string; Icon: Icon; tone: string }> = {
  mention: { label: 'Mention', Icon: At, tone: 'bg-danger-solid' },
  direct_message: { label: 'Direct message', Icon: EnvelopeSimple, tone: 'bg-link' },
  comment: { label: 'Reply', Icon: ArrowBendUpLeft, tone: 'bg-link' },
  reaction: { label: 'Reaction', Icon: Smiley, tone: 'bg-warning' },
  invitation: { label: 'Invitation', Icon: Plus, tone: 'bg-success' },
  reminder: { label: 'Reminder', Icon: Alarm, tone: 'bg-accent' },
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
  const readInbox = () => {
    void utils.inbox.list.cancel().then(() => utils.inbox.list.invalidate());
    void utils.inbox.unreadCount.cancel().then(() => utils.inbox.unreadCount.invalidate());
  };
  useTopic(
    workspaceId && userId ? topics.user(workspaceId, userId) : undefined,
    readInbox,
    readInbox,
  );

  const markAllRead = trpc.inbox.markAllRead.useMutation({
    onSettled: () => {
      void utils.inbox.list.invalidate();
      void utils.inbox.unreadCount.invalidate();
    },
  });

  const loading = workspace.isPending || inbox.isPending;
  const items = inbox.data?.notifications ?? [];
  const unread = items.filter((item) => item.readAt === null).length;
  const selected = TABS.find((entry) => entry.id === tab) ?? TABS[0];
  const shown = selected?.types
    ? items.filter((item) => selected.types?.includes(item.type))
    : items;

  return (
    <Page>
      <PageHeader
        actions={
          unread > 0 && workspaceId ? (
            <Button
              disabled={markAllRead.isPending}
              onClick={() => markAllRead.mutate({ workspaceId })}
              size="sm"
              variant="ghost"
            >
              Mark all as read
            </Button>
          ) : null
        }
        icon={<Bell size={20} />}
        subtitle={unread > 0 ? `${unread} unread` : undefined}
        title={VIEW_TITLE[view]}
      >
        <fieldset
          aria-label="Kinds of activity"
          className="m-0 flex min-w-0 flex-wrap gap-1 border-0 p-0"
        >
          {TABS.map((entry) => (
            <PageTab active={tab === entry.id} key={entry.id} onClick={() => setTab(entry.id)}>
              {entry.label}
            </PageTab>
          ))}
        </fieldset>
      </PageHeader>
      <PageBody>
        {loading ? (
          <ChannelSkeleton />
        ) : shown.length === 0 ? (
          <EmptyState
            // All of it, cleared: the one place the Stoop mark appears in the
            // app, as a small reward for finishing (peak-end, DESIGN.md).
            {...(tab === 'all' ? { art: <Mark size={44} /> } : { icon: <Bell size={24} /> })}
            title={tab === 'all' ? 'You are all caught up' : `No ${selected?.label.toLowerCase()}`}
            description="Mentions, direct messages, replies, reactions and reminders arrive here as they happen."
          />
        ) : (
          <ul aria-label="Notifications">
            {/* A row that leaves (read, in the Unread view) collapses away. */}
            <AnimatePresence initial={false}>
              {shown.map((item) => (
                <m.li
                  className="overflow-hidden"
                  exit={{ opacity: 0, height: 0, transition: ENTER }}
                  key={item.id}
                >
                  <ActivityRow
                    notification={item}
                    workspaceId={workspaceId ?? ''}
                    workspaceSlug={workspaceSlug}
                  />
                </m.li>
              ))}
            </AnimatePresence>
          </ul>
        )}
      </PageBody>
    </Page>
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
    Icon: Bell,
    tone: 'bg-tertiary',
  };
  const KindIcon = kind.Icon;
  const actor = notification.actorName ?? 'Stoop';

  function open() {
    if (unread && workspaceId) markRead.mutate({ workspaceId, id: notification.id });
    if (notification.url) router.push(`/w/${workspaceSlug}${notification.url}`);
  }

  return (
    <div className={cn(ROW, 'group', unread && 'bg-selected')}>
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
              'border-2 border-surface text-on-accent',
              kind.tone,
            )}
          >
            <KindIcon size={9} weight="bold" />
          </span>
        </span>

        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="truncate font-bold text-message text-primary">{actor}</span>
            <span className="shrink-0 text-tertiary text-xs">{kind.label}</span>
            <span className="ml-auto shrink-0 text-tertiary text-xs">
              {relativeTime(new Date(notification.createdAt))}
            </span>
          </span>
          <span className="truncate text-secondary text-sm">{notification.title}</span>
          {notification.body ? (
            <span className="line-clamp-2 text-message text-primary leading-message">
              {withGlyphs(notification.body)}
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
