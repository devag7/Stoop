'use client';

import { useChannelLabels } from '@/components/chat/useChannelLabels';
import { EmptyState } from '@/components/ui/EmptyState';
import { LoadFailed } from '@/components/ui/LoadFailed';
import { PopoverMenu } from '@/components/ui/Menu';
import { Page, PageBody, PageHeader, PageTab, ROW } from '@/components/ui/Page';
import { ListSkeleton } from '@/components/ui/Skeleton';
import { useToast } from '@/components/ui/Toast';
import { WhenPicker } from '@/components/ui/WhenPicker';
import { type Draft, listDrafts, onDraftsChanged, removeDraft } from '@/lib/chat/drafts';
import { listState } from '@/lib/list-state';
import { describeReminder } from '@/lib/reminders';
import { trpc } from '@/lib/trpc';
import { PaperPlaneTilt, PencilSimpleLine } from '@phosphor-icons/react';
import { cn } from '@stoop/ui';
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
  const state = listState(workspace, scheduled);

  return (
    <Page>
      <PageHeader icon={<PaperPlaneTilt size={20} />} title="Drafts & scheduled">
        <PageTab
          active={tab === 'scheduled'}
          count={items.length}
          onClick={() => setTab('scheduled')}
        >
          Scheduled
        </PageTab>
        <PageTab active={tab === 'drafts'} count={drafts.length} onClick={() => setTab('drafts')}>
          Drafts
        </PageTab>
      </PageHeader>
      <PageBody>
        {tab === 'scheduled' ? (
          state.status === 'loading' ? (
            <ListSkeleton label="Loading scheduled messages" lines={2} trailing />
          ) : state.status === 'error' ? (
            <LoadFailed error={state.error} onRetry={state.retry} what="your scheduled messages" />
          ) : items.length === 0 ? (
            <EmptyState
              icon={<PaperPlaneTilt size={24} />}
              title="Nothing scheduled"
              description="Write a message and use the arrow beside Send to post it later — up to 120 days ahead."
            />
          ) : (
            <ul>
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
            icon={<PencilSimpleLine size={24} />}
            title="No drafts"
            description="Anything you start writing and do not send is kept here, in this browser, until you finish it."
          />
        ) : (
          <>
            <p className="border-border-subtle border-b bg-sunken px-5 py-2 text-secondary text-xs">
              Drafts are kept in this browser only — they do not follow you to another device.
            </p>
            <ul>
              {drafts.map((draft) => {
                const { label, href } = labelFor(draft.id);
                return (
                  <li className={cn(ROW, 'items-center')} key={draft.key}>
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <Link
                        className="font-bold text-message text-primary hover:underline"
                        href={href}
                      >
                        {label}
                      </Link>
                      <p className="line-clamp-2 whitespace-pre-line text-secondary text-base">
                        {draft.body}
                      </p>
                    </div>
                    <Link className={ACTION} href={href}>
                      Continue
                    </Link>
                    <button
                      className={cn(ACTION, 'hover:bg-danger-bg hover:text-danger')}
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
      </PageBody>
    </Page>
  );
}

/** A small text action at the end of a row. */
const ACTION =
  'flex h-7 shrink-0 items-center rounded-md px-2 font-semibold text-secondary text-sm transition-colors duration-fast ease-out hover:bg-active hover:text-primary disabled:opacity-40';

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
    <li className={cn(ROW, 'flex-col items-stretch gap-1', failed && 'bg-danger-bg')}>
      <div className="flex items-baseline justify-between gap-3">
        <Link className="font-bold text-message text-primary hover:underline" href={href}>
          {label}
        </Link>
        <span
          className={cn('shrink-0 text-xs', failed ? 'font-semibold text-danger' : 'text-tertiary')}
        >
          {sending ? 'sending…' : failed ? 'not sent' : describeReminder(sendAt, new Date())}
        </span>
      </div>

      <p className="line-clamp-3 whitespace-pre-line text-message text-primary leading-message">
        {body}
      </p>

      {failed ? <p className="text-danger text-sm">{error}</p> : null}

      <div className="-ml-2 flex items-center gap-1">
        {failed ? null : (
          <button
            className={ACTION}
            disabled={!workspaceId || sending || sendNow.isPending}
            onClick={() => workspaceId && sendNow.mutate({ workspaceId, id })}
            type="button"
          >
            Send now
          </button>
        )}
        <button
          className={ACTION}
          disabled={!workspaceId || sending}
          aria-expanded={picking}
          aria-haspopup="menu"
          onClick={() => setPicking((value) => !value)}
          ref={anchor}
          type="button"
        >
          {failed ? 'Reschedule to retry' : 'Reschedule'}
        </button>
        <button
          className={cn(ACTION, 'hover:bg-danger-bg hover:text-danger')}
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
            onClose={() => {
              setPicking(false);
              // Back to the button that opened it, as the other menus do.
              anchor.current?.focus();
            }}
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
