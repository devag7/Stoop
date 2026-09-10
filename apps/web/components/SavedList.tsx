'use client';

import { EmptyState } from '@/components/EmptyState';
import { Skeleton } from '@/components/Skeleton';
import { relativeTime } from '@/lib/dates';
import { setActiveWorkspaceId, trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import Link from 'next/link';
import { useEffect, useState } from 'react';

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

  useEffect(() => {
    setActiveWorkspaceId(workspaceId);
  }, [workspaceId]);

  const saved = trpc.saved.list.useQuery(
    { workspaceId, includeCompleted: showDone },
    { enabled: ready },
  );

  const refresh = () => {
    void utils.saved.list.invalidate();
  };

  const setCompleted = trpc.saved.setCompleted.useMutation({ onSuccess: refresh });
  const remove = trpc.saved.remove.useMutation({ onSuccess: refresh });

  const items = saved.data?.items ?? [];
  const titles = saved.data?.titles ?? {};

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-10">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <p className="label-caps">Workspace</p>
          <h1 className="font-display font-semibold text-2xl text-primary tracking-tight">Saved</h1>
        </div>

        <label className="flex cursor-pointer items-center gap-1.5 text-tertiary text-xs">
          <input
            checked={showDone}
            className="accent-accent"
            onChange={(event) => setShowDone(event.target.checked)}
            type="checkbox"
          />
          Show what I have finished with
        </label>
      </header>

      {workspace.isPending || saved.isPending ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          title="Nothing saved"
          description="Save a message or a work item to come back to it — there is a Save action on every message, and it can carry a time to remind you."
        />
      ) : (
        <ul className="flex flex-col gap-1.5">
          {items.map((item) => {
            const text = titles[item.messageId ?? item.workItemId ?? item.documentId ?? ''];
            const due = item.remindAt ? new Date(item.remindAt) <= new Date() : false;
            const done = Boolean(item.completedAt);

            return (
              <li
                className={cn(
                  'flex items-start gap-3 rounded-lg border bg-surface px-3.5 py-3 transition-colors duration-fast ease-out',
                  due && !done ? 'border-accent-300' : 'border-border-subtle',
                  done && 'opacity-55',
                )}
                key={item.id}
              >
                <input
                  aria-label={done ? 'Put this back on the list' : 'Finished with this'}
                  checked={done}
                  className="mt-0.5 size-4 shrink-0 accent-accent"
                  disabled={!workspaceId}
                  onChange={() =>
                    workspaceId &&
                    setCompleted.mutate({ workspaceId, id: item.id, completed: !done })
                  }
                  type="checkbox"
                />

                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex items-center gap-2">
                    <Kind item={item} />
                    {item.remindAt ? (
                      <span
                        className={cn(
                          'font-mono text-2xs tracking-caps',
                          due && !done ? 'text-accent' : 'text-tertiary',
                        )}
                      >
                        {due ? 'due' : 'in'} {relativeTime(new Date(item.remindAt))}
                      </span>
                    ) : null}
                  </span>

                  {text ? (
                    item.workItemId ? (
                      <Link
                        className="truncate font-medium text-primary text-sm hover:underline"
                        href={`/w/${workspaceSlug}/i/${item.workItemId}`}
                      >
                        {text}
                      </Link>
                    ) : (
                      <p className="line-clamp-2 text-primary text-sm">{text}</p>
                    )
                  ) : (
                    // Not an error, and not blank: the row is yours, the thing
                    // it points at is no longer readable by you.
                    <p className="text-tertiary text-sm italic">
                      You no longer have access to this.
                    </p>
                  )}

                  {item.note ? <p className="text-secondary text-xs">{item.note}</p> : null}
                </div>

                <button
                  aria-label="Remove from saved"
                  className="shrink-0 rounded px-1 text-tertiary text-xs transition-colors duration-fast ease-out hover:text-danger"
                  onClick={() => workspaceId && remove.mutate({ workspaceId, id: item.id })}
                  type="button"
                >
                  ×
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function Kind({
  item,
}: {
  item: { messageId: string | null; workItemId: string | null; documentId: string | null };
}) {
  const label = item.messageId ? 'Message' : item.workItemId ? 'Work item' : 'Document';
  return <span className="font-mono text-2xs text-tertiary uppercase tracking-caps">{label}</span>;
}
