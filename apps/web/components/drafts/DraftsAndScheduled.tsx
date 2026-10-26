'use client';

import { useChannelLabels } from '@/components/chat/useChannelLabels';
import { EmptyState } from '@/components/ui/EmptyState';
import { PopoverMenu } from '@/components/ui/Menu';
import { Skeleton } from '@/components/ui/Skeleton';
import { useToast } from '@/components/ui/Toast';
import { WhenPicker } from '@/components/ui/WhenPicker';
import { type Draft, listDrafts, onDraftsChanged, removeDraft } from '@/lib/chat/drafts';
import { describeReminder } from '@/lib/reminders';
import { setActiveWorkspaceId, trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

type Tab = 'scheduled' | 'drafts';

/**
 * Everything you have written and not sent.
 *
 * Two different things share the page because they answer the same question —
 * "what did I leave half done?" — even though they live in different places:
 * scheduled messages are rows on the server, waiting for a time; drafts are
 * text in this browser, waiting for you. The header of the Drafts tab says which.
 */
export function DraftsAndScheduled({ workspaceSlug }: { workspaceSlug: string }) {
  const [tab, setTab] = useState<Tab>('scheduled');
  const workspace = trpc.workspace.bySlug.useQuery({ slug: workspaceSlug });
  const workspaceId = workspace.data?.id;
  const ready = Boolean(workspaceId);

  useEffect(() => {
    setActiveWorkspaceId(workspaceId);
  }, [workspaceId]);

  const scheduled = trpc.scheduledMessage.list.useQuery({ workspaceId }, { enabled: ready });
  const labelFor = useChannelLabels(workspaceId, workspaceSlug);

  // Read after mount: the server render has no `localStorage`, and a list that
  // differs between server and client is a hydration error waiting to happen.
  const [drafts, setDrafts] = useState<Draft[]>([]);
  useEffect(() => {
    const read = () => setDrafts(listDrafts().filter((draft) => draft.kind === 'channel'));
    read();
    return onDraftsChanged(read);
  }, []);

  const items = scheduled.data?.items ?? [];

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-10">
      <header className="flex flex-col gap-0.5">
        <p className="label-caps">Workspace</p>
        <h1 className="font-display font-semibold text-2xl text-primary tracking-tight">
          Drafts &amp; scheduled
        </h1>
      </header>

      <div className="flex gap-1 border-border-subtle border-b" role="tablist">
        <TabButton
          active={tab === 'scheduled'}
          count={items.length}
          onClick={() => setTab('scheduled')}
        >
          Scheduled
        </TabButton>
        <TabButton active={tab === 'drafts'} count={drafts.length} onClick={() => setTab('drafts')}>
          Drafts
        </TabButton>
      </div>

      {tab === 'scheduled' ? (
        workspace.isPending || scheduled.isPending ? (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            title="Nothing scheduled"
            description="Write a message and use the arrow beside Send to post it later — up to 120 days ahead."
          />
        ) : (
          <ul className="flex flex-col gap-1.5">
            {items.map((item) => (
              <ScheduledRow
                key={item.id}
                {...labelFor(item.channelId)}
                body={item.body}
                error={item.error}
                id={item.id}
                sendAt={new Date(item.sendAt)}
                sending={item.status === 'sending'}
                workspaceId={workspaceId}
              />
            ))}
          </ul>
        )
      ) : drafts.length === 0 ? (
        <EmptyState
          title="No drafts"
          description="Anything you start writing and do not send is kept here, in this browser, until you finish it."
        />
      ) : (
        <>
          <p className="text-tertiary text-xs">
            Drafts are kept in this browser only — they do not follow you to another device.
          </p>
          <ul className="flex flex-col gap-1.5">
            {drafts.map((draft) => {
              const { label, href } = labelFor(draft.id);
              return (
                <li
                  className="flex items-start gap-3 rounded-lg border border-border-subtle bg-surface px-3.5 py-3"
                  key={draft.key}
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <Link className="font-bold text-primary text-sm hover:underline" href={href}>
                      {label}
                    </Link>
                    <p className="line-clamp-2 whitespace-pre-line text-secondary text-sm">
                      {draft.body}
                    </p>
                  </div>
                  <Link
                    className="rounded px-2 py-1 font-medium text-secondary text-xs hover:bg-hover hover:text-primary"
                    href={href}
                  >
                    Continue
                  </Link>
                  <button
                    className="rounded px-2 py-1 font-medium text-tertiary text-xs hover:bg-danger-bg hover:text-danger"
                    onClick={() => removeDraft(draft.key)}
                    type="button"
                  >
                    Delete
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

function TabButton({
  active,
  count,
  onClick,
  children,
}: {
  active: boolean;
  count: number;
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      aria-selected={active}
      className={cn(
        '-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 font-medium text-sm transition-colors duration-fast ease-out',
        active
          ? 'border-accent text-primary'
          : 'border-transparent text-tertiary hover:text-primary',
      )}
      onClick={onClick}
      role="tab"
      type="button"
    >
      {children}
      {count > 0 ? (
        <span className="rounded-full bg-muted px-1.5 font-bold text-2xs text-secondary">
          {count}
        </span>
      ) : null}
    </button>
  );
}

function ScheduledRow({
  id,
  workspaceId,
  label,
  href,
  body,
  sendAt,
  error,
  sending,
}: {
  id: string;
  workspaceId: string | undefined;
  label: string;
  href: string;
  body: string;
  sendAt: Date;
  error: string | null;
  sending: boolean;
}) {
  const utils = trpc.useUtils();
  const toast = useToast();
  const refresh = () => void utils.scheduledMessage.list.invalidate();

  const sendNow = trpc.scheduledMessage.sendNow.useMutation({
    onSuccess: () => {
      refresh();
      toast('Sending…');
    },
  });
  const reschedule = trpc.scheduledMessage.update.useMutation({ onSuccess: refresh });
  const cancel = trpc.scheduledMessage.cancel.useMutation({
    onSuccess: () => {
      refresh();
      toast('Scheduled message deleted');
    },
  });

  const [picking, setPicking] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const failed = Boolean(error);

  return (
    <li
      className={cn(
        'flex flex-col gap-2 rounded-lg border bg-surface px-3.5 py-3',
        failed ? 'border-danger/50' : 'border-border-subtle',
      )}
    >
      <div className="flex items-baseline justify-between gap-3">
        <Link className="font-bold text-primary text-sm hover:underline" href={href}>
          {label}
        </Link>
        <span
          className={cn(
            'font-mono text-2xs tracking-caps',
            failed ? 'text-danger' : 'text-tertiary',
          )}
        >
          {sending ? 'sending…' : failed ? 'not sent' : describeReminder(sendAt, new Date())}
        </span>
      </div>

      <p className="line-clamp-3 whitespace-pre-line text-primary text-sm">{body}</p>

      {failed ? <p className="text-danger text-xs">{error}</p> : null}

      <div className="flex items-center gap-1">
        {failed ? null : (
          <button
            className="rounded px-2 py-1 font-medium text-secondary text-xs hover:bg-hover hover:text-primary disabled:opacity-40"
            disabled={!workspaceId || sending || sendNow.isPending}
            onClick={() => workspaceId && sendNow.mutate({ workspaceId, id })}
            type="button"
          >
            Send now
          </button>
        )}
        <button
          className="rounded px-2 py-1 font-medium text-secondary text-xs hover:bg-hover hover:text-primary disabled:opacity-40"
          disabled={!workspaceId || sending}
          onClick={() => setPicking((value) => !value)}
          ref={anchor}
          type="button"
        >
          {failed ? 'Reschedule to retry' : 'Reschedule'}
        </button>
        <button
          className="rounded px-2 py-1 font-medium text-tertiary text-xs hover:bg-danger-bg hover:text-danger disabled:opacity-40"
          disabled={!workspaceId || sending}
          onClick={() => workspaceId && cancel.mutate({ workspaceId, id })}
          type="button"
        >
          Delete
        </button>
        {picking ? (
          <PopoverMenu
            anchor={anchor.current}
            align="left"
            onClose={() => setPicking(false)}
            width={260}
          >
            <WhenPicker
              heading="Reschedule"
              onPick={(at) => {
                setPicking(false);
                if (!workspaceId) return;
                reschedule.mutate(
                  { workspaceId, id, sendAt: at },
                  {
                    onSuccess: () => toast(`Scheduled for ${describeReminder(at, new Date())}`),
                  },
                );
              }}
            />
          </PopoverMenu>
        ) : null}
      </div>
    </li>
  );
}
