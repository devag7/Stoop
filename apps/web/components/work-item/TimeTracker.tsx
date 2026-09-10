'use client';

import { trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import { useEffect, useState } from 'react';

/**
 * The timer, and what has been logged against this item.
 *
 * A running timer is an entry with no end, so "is one running" is a fact about
 * the database rather than about this tab — which matters, because people start
 * a timer on a laptop and stop it from a phone.
 *
 * The elapsed figure ticks locally off `startedAt` rather than by polling. A
 * clock that only moves when a query refetches reads as broken, and asking the
 * server what time it is once a second to render a number the browser already
 * knows is a request that buys nothing.
 */

function hhmmss(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  return [hours, minutes, rest].map((part) => String(part).padStart(2, '0')).join(':');
}

/**
 * Hours and minutes, for a total nobody needs to the second.
 *
 * Anything under a minute is "under a minute" rather than "0m". A sixteen
 * second entry rendered as `0m` reads as *nothing was recorded*, which is the
 * one thing a timer must never appear to have done — the first instinct is to
 * start it again, and now there are two entries.
 */
function humanDuration(totalSeconds: number): string {
  if (totalSeconds > 0 && totalSeconds < 60) return 'under a minute';

  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.round((totalSeconds % 3600) / 60);
  if (hours === 0) return `${minutes}m`;
  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
}

export function TimeTracker({
  workspaceId,
  workItemId,
}: {
  workspaceId: string | undefined;
  workItemId: string;
}) {
  const utils = trpc.useUtils();
  const enabled = Boolean(workspaceId);

  const running = trpc.time.running.useQuery({ workspaceId }, { enabled });
  const entries = trpc.time.list.useQuery({ workspaceId, workItemId }, { enabled });

  const [now, setNow] = useState(() => Date.now());
  const active = running.data?.entry ?? null;
  const onThisItem = active?.workItemId === workItemId;

  useEffect(() => {
    if (!active) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [active]);

  const refresh = async () => {
    await Promise.all([
      utils.time.running.invalidate(),
      utils.time.list.invalidate({ workspaceId, workItemId }),
    ]);
  };

  const start = trpc.time.start.useMutation({ onSuccess: refresh });
  const stop = trpc.time.stop.useMutation({ onSuccess: refresh });

  const elapsed = active ? (now - new Date(active.startedAt).getTime()) / 1000 : 0;
  const total = entries.data?.totalSeconds ?? 0;

  return (
    <section className="flex items-center gap-3 border-border-subtle border-b px-4 py-2.5">
      <h2 className="font-mono text-2xs text-tertiary uppercase tracking-caps">Time</h2>

      {onThisItem ? (
        <span className="font-mono text-accent text-sm tabular-nums">{hhmmss(elapsed)}</span>
      ) : total > 0 ? (
        <span className="font-mono text-secondary text-sm">{humanDuration(total)}</span>
      ) : (
        <span className="text-tertiary text-xs">Nothing logged</span>
      )}

      <span className="flex-1" />

      {onThisItem ? (
        <button
          className={cn(
            'rounded-md bg-accent px-2.5 py-1 font-medium text-2xs text-on-accent',
            'transition-opacity duration-fast ease-out disabled:opacity-60',
          )}
          disabled={!workspaceId || stop.isPending}
          onClick={() => workspaceId && stop.mutate({ workspaceId })}
          type="button"
        >
          Stop
        </button>
      ) : (
        <button
          className={cn(
            'rounded-md border border-border-subtle px-2.5 py-1 font-medium text-2xs text-secondary',
            'transition-colors duration-fast ease-out hover:bg-hover hover:text-primary',
            'disabled:opacity-60',
          )}
          disabled={!workspaceId || start.isPending}
          onClick={() => workspaceId && start.mutate({ workItemId, workspaceId })}
          type="button"
        >
          Start
        </button>
      )}

      {/*
        A timer running on a *different* item is the case worth naming. The
        start button above would be refused by the API, and "conflict" with no
        explanation is how somebody ends up thinking the button is broken.
      */}
      {active && !onThisItem ? (
        <span className="text-tertiary text-2xs">A timer is running elsewhere</span>
      ) : null}

      {start.error ? <span className="text-danger text-2xs">{start.error.message}</span> : null}
    </section>
  );
}
