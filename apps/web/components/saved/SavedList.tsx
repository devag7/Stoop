'use client';

import { EmptyState } from '@/components/ui/EmptyState';
import { LoadFailed } from '@/components/ui/LoadFailed';
import { Page, PageBody, PageHeader, ROW } from '@/components/ui/Page';
import { ListSkeleton } from '@/components/ui/Skeleton';
import { useToast } from '@/components/ui/Toast';
import { relativeTime } from '@/lib/dates';
import { listState } from '@/lib/list-state';
import { ENTER } from '@/lib/motion';
import { trpc } from '@/lib/trpc';
import { BookmarkSimple, X } from '@phosphor-icons/react';
import { cn } from '@stoop/ui';
import { keepPreviousData } from '@tanstack/react-query';
import { AnimatePresence, m } from 'motion/react';
import Link from 'next/link';
import { useState } from 'react';

/**
 * What you said you would come back to.
 *
 * Ordered by reminder rather than by age: a list sorted only by when you saved
 * things buries the one you asked to be reminded about under everything saved
 * since, which is the exact failure that makes people stop using the feature.
 *
 * A saved message shows its first line and nothing else. Saving is not a read
 * grant — the API re-checks channel visibility on every read and returns no
 * text for a message in a channel you have since left — so a row with no text
 * is a real state, and it says so rather than rendering an empty line.
 */
export function SavedList({ workspaceSlug }: { workspaceSlug: string }) {
  const utils = trpc.useUtils();
  const [showDone, setShowDone] = useState(false);

  const workspace = trpc.workspace.bySlug.useQuery({ slug: workspaceSlug });
  const workspaceId = workspace.data?.id;
  const ready = Boolean(workspaceId);

  const saved = trpc.saved.list.useQuery(
    { workspaceId, includeCompleted: showDone },
    // Showing or hiding what is finished keeps the list on screen until the
    // other version arrives, instead of flashing back to a skeleton.
    { enabled: ready, placeholderData: keepPreviousData },
  );
  const state = listState(workspace, saved);

  const toast = useToast();
  const key = { workspaceId, includeCompleted: showDone };

  /**
   * Done and Remove answer at once: the row leaves (collapsing, 180 ms) the
   * moment it is clicked, not when the server's reply arrives. Cancel first,
   * so a refresh already in flight can't put it back; on failure the list is
   * restored and says so.
   */
  const leaveAtOnce = async (id: string, completed: boolean | 'removed') => {
    await utils.saved.list.cancel(key);
    const before = utils.saved.list.getData(key);
    utils.saved.list.setData(key, (current) => {
      if (!current) return current;
      const items =
        completed === 'removed' || (completed && !showDone)
          ? current.items.filter((item) => item.id !== id)
          : current.items.map((item) =>
              item.id === id ? { ...item, completedAt: completed ? new Date() : null } : item,
            );
      return { ...current, items };
    });
    return { before };
  };
  const putBack = (context: Awaited<ReturnType<typeof leaveAtOnce>> | undefined) => {
    if (context?.before) utils.saved.list.setData(key, context.before);
    toast('Couldn’t update your saved items. Try again.');
  };
  const refresh = () => {
    void utils.saved.list.invalidate();
  };

  const setCompleted = trpc.saved.setCompleted.useMutation({
    onMutate: ({ id, completed }) => leaveAtOnce(id, completed),
    onError: (_error, _input, context) => putBack(context),
    onSettled: refresh,
  });
  const remove = trpc.saved.remove.useMutation({
    onMutate: ({ id }) => leaveAtOnce(id, 'removed'),
    onError: (_error, _input, context) => putBack(context),
    onSettled: refresh,
  });

  const items = saved.data?.items ?? [];
  const titles = saved.data?.titles ?? {};

  return (
    <Page>
      <PageHeader
        actions={
          <label className="flex cursor-pointer items-center gap-1.5 text-secondary text-sm">
            <input
              checked={showDone}
              className="accent-accent"
              onChange={(event) => setShowDone(event.target.checked)}
              type="checkbox"
            />
            Show what I have finished with
          </label>
        }
        icon={<BookmarkSimple size={20} />}
        subtitle={items.length > 0 ? `${items.length} saved` : undefined}
        title="Saved"
      />
      <PageBody>
        {state.status === 'loading' ? (
          <ListSkeleton label="Loading saved items" lead="check" lines={2} trailing />
        ) : state.status === 'error' ? (
          <LoadFailed error={state.error} onRetry={state.retry} what="your saved items" />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<BookmarkSimple size={24} />}
            title="Nothing saved"
            description="Save a message to come back to it — there is a Save action on every message, and it can carry a time to remind you."
          />
        ) : (
          <ul>
            <AnimatePresence initial={false}>
              {items.map((item) => {
                const text = titles[item.messageId ?? item.documentId ?? ''];
                const due = item.remindAt ? new Date(item.remindAt) <= new Date() : false;
                const done = Boolean(item.completedAt);

                return (
                  <m.li
                    className={cn(ROW, 'overflow-hidden', due && !done && 'bg-accent-subtle')}
                    // Collapses as it leaves, so the rows below slide up
                    // instead of jumping (one of DESIGN.md's two layout
                    // animations).
                    exit={{
                      opacity: 0,
                      height: 0,
                      paddingTop: 0,
                      paddingBottom: 0,
                      borderBottomWidth: 0,
                      transition: ENTER,
                    }}
                    key={item.id}
                  >
                    <input
                      aria-label={done ? 'Put this back on the list' : 'Finished with this'}
                      checked={done}
                      className="mt-1 size-4 shrink-0 accent-accent"
                      disabled={!workspaceId}
                      onChange={() =>
                        workspaceId &&
                        setCompleted.mutate({ workspaceId, id: item.id, completed: !done })
                      }
                      type="checkbox"
                    />

                    <div
                      className={cn('flex min-w-0 flex-1 flex-col gap-0.5', done && 'opacity-55')}
                    >
                      <span className="flex items-baseline gap-2">
                        <span className="font-semibold text-secondary text-xs">
                          {item.messageId ? 'Message' : 'Document'}
                        </span>
                        {item.remindAt ? (
                          <span
                            className={cn(
                              'ml-auto shrink-0 text-xs',
                              due && !done
                                ? 'font-semibold text-accent-subtle-text'
                                : 'text-tertiary',
                            )}
                          >
                            {due ? 'due' : 'in'} {relativeTime(new Date(item.remindAt))}
                          </span>
                        ) : null}
                      </span>

                      {text ? (
                        item.documentId ? (
                          <Link
                            className="truncate font-semibold text-message text-primary hover:underline"
                            href={`/w/${workspaceSlug}/d/${item.documentId}`}
                          >
                            {text}
                          </Link>
                        ) : (
                          <p className="line-clamp-2 text-message text-primary leading-message">
                            {text}
                          </p>
                        )
                      ) : (
                        // Not an error, and not blank: the row is yours, the thing
                        // it points at is no longer readable by you.
                        <p className="text-message text-tertiary italic">
                          You no longer have access to this.
                        </p>
                      )}

                      {item.note ? <p className="text-secondary text-sm">{item.note}</p> : null}
                    </div>

                    <button
                      aria-label="Remove from saved"
                      className="flex size-7 shrink-0 items-center justify-center rounded-md text-tertiary transition-colors duration-fast ease-out hover:bg-danger-bg hover:text-danger"
                      onClick={() => workspaceId && remove.mutate({ workspaceId, id: item.id })}
                      type="button"
                    >
                      <X aria-hidden="true" size={14} />
                    </button>
                  </m.li>
                );
              })}
            </AnimatePresence>
          </ul>
        )}
      </PageBody>
    </Page>
  );
}
