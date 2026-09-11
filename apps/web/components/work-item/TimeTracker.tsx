'use client';

import { trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import { type FormEvent, useEffect, useState } from 'react';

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
 *
 * Most time is not timed. People fill in what they worked on at the end of the
 * day, so an entry can also be logged after the fact — and taken back, because
 * a mistyped "300 minutes" on somebody's timesheet is otherwise permanent.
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

/** A `datetime-local` value in the browser's own zone, which is what the input shows. */
function localInputValue(date: Date): string {
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

const dayAndTime = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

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
  const [logging, setLogging] = useState(false);
  const [showEntries, setShowEntries] = useState(false);
  const [startedAt, setStartedAt] = useState(() =>
    localInputValue(new Date(Date.now() - 30 * 60 * 1000)),
  );
  const [minutes, setMinutes] = useState('30');
  const [note, setNote] = useState('');
  const [billable, setBillable] = useState(false);

  const active = running.data?.entry ?? null;
  const onThisItem = active?.workItemId === workItemId;

  useEffect(() => {
    if (!active) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [active]);

  // Cancel, then invalidate. Invalidating a query whose first fetch is still in
  // flight does not refetch — React Query joins the pending request, which
  // left before the write — so an entry logged right after the page opened
  // was saved and never shown. Cancelling drops that stale request first.
  const refresh = async () => {
    const listInput = { workspaceId, workItemId };
    await Promise.all([utils.time.running.cancel(), utils.time.list.cancel(listInput)]);
    await Promise.all([utils.time.running.invalidate(), utils.time.list.invalidate(listInput)]);
  };

  const start = trpc.time.start.useMutation({ onSuccess: refresh });
  const stop = trpc.time.stop.useMutation({ onSuccess: refresh });
  const log = trpc.time.log.useMutation({
    onSuccess: async () => {
      setLogging(false);
      setNote('');
      setShowEntries(true);
      await refresh();
    },
  });
  const remove = trpc.time.remove.useMutation({ onSuccess: refresh });

  const elapsed = active ? (now - new Date(active.startedAt).getTime()) / 1000 : 0;
  const total = entries.data?.totalSeconds ?? 0;
  // The running entry is the timer above; listing it again with a Remove beside
  // it would offer a way to lose the time being tracked right now.
  const finished = (entries.data?.entries ?? []).filter((entry) => entry.endedAt !== null);
  const error = start.error ?? log.error ?? remove.error;

  const minutesValue = Number(minutes);
  const startValue = new Date(startedAt);
  const canLog =
    Boolean(workspaceId) &&
    Number.isFinite(minutesValue) &&
    minutesValue > 0 &&
    !Number.isNaN(startValue.getTime());

  function submitLog(event: FormEvent) {
    event.preventDefault();
    if (!workspaceId || !canLog) return;
    log.mutate({
      workspaceId,
      workItemId,
      startedAt: startValue,
      endedAt: new Date(startValue.getTime() + minutesValue * 60 * 1000),
      isBillable: billable,
      ...(note.trim() ? { description: note.trim() } : {}),
    });
  }

  return (
    <section className="flex flex-col gap-2 border-border-subtle border-b px-4 py-2.5">
      <div className="flex items-center gap-3">
        <h2 className="font-mono text-2xs text-tertiary uppercase tracking-caps">Time</h2>

        {onThisItem ? (
          <span className="font-mono text-accent text-sm tabular-nums">{hhmmss(elapsed)}</span>
        ) : total > 0 ? (
          <span className="font-mono text-secondary text-sm">{humanDuration(total)}</span>
        ) : (
          <span className="text-tertiary text-xs">Nothing logged</span>
        )}

        {finished.length > 0 ? (
          <button
            aria-expanded={showEntries}
            className={textButton}
            onClick={() => setShowEntries((open) => !open)}
            type="button"
          >
            {finished.length} {finished.length === 1 ? 'entry' : 'entries'}
          </button>
        ) : null}

        <span className="flex-1" />

        <button
          aria-expanded={logging}
          className={textButton}
          onClick={() => setLogging((open) => !open)}
          type="button"
        >
          Log time
        </button>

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
      </div>

      {/*
        A timer running on a *different* item is the case worth naming. The
        start button above would be refused by the API, and "conflict" with no
        explanation is how somebody ends up thinking the button is broken.
      */}
      {active && !onThisItem ? (
        <span className="text-tertiary text-2xs">A timer is running elsewhere</span>
      ) : null}

      {logging ? (
        <form className="flex flex-wrap items-end gap-2" onSubmit={submitLog}>
          <label className="flex flex-col gap-1">
            <span className="text-2xs text-tertiary">Started</span>
            <input
              className={inputClass}
              onChange={(event) => setStartedAt(event.target.value)}
              type="datetime-local"
              value={startedAt}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-2xs text-tertiary">Minutes</span>
            <input
              className={cn(inputClass, 'w-20')}
              inputMode="numeric"
              min={1}
              onChange={(event) => setMinutes(event.target.value)}
              type="number"
              value={minutes}
            />
          </label>
          <label className="flex min-w-40 flex-1 flex-col gap-1">
            <span className="text-2xs text-tertiary">What was it</span>
            <input
              className={inputClass}
              maxLength={500}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Optional"
              value={note}
            />
          </label>
          <label className="flex items-center gap-1.5 py-1.5 text-secondary text-xs">
            <input
              checked={billable}
              onChange={(event) => setBillable(event.target.checked)}
              type="checkbox"
            />
            Billable
          </label>
          <button
            className={cn(
              'rounded-md bg-accent px-2.5 py-1.5 font-medium text-2xs text-on-accent',
              'transition-opacity duration-fast ease-out disabled:opacity-60',
            )}
            disabled={!canLog || log.isPending}
            type="submit"
          >
            Add entry
          </button>
        </form>
      ) : null}

      {showEntries && finished.length > 0 ? (
        <ul className="flex flex-col gap-0.5">
          {finished.map((entry) => (
            <li className="group flex items-center gap-2 text-xs" key={entry.id}>
              <span className="w-16 font-mono text-secondary">
                {humanDuration(entry.durationSeconds ?? 0)}
              </span>
              <span className="text-tertiary">{dayAndTime.format(new Date(entry.startedAt))}</span>
              <span className="min-w-0 flex-1 truncate text-secondary">
                {entry.description ?? (entry.source === 'manual' ? 'Logged by hand' : 'Timer')}
              </span>
              {entry.isBillable ? <span className="text-2xs text-tertiary">Billable</span> : null}
              <button
                aria-label={`Remove the ${humanDuration(entry.durationSeconds ?? 0)} entry`}
                className={cn(textButton, 'hover:text-danger')}
                disabled={remove.isPending}
                onClick={() => workspaceId && remove.mutate({ workspaceId, id: entry.id })}
                type="button"
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {error ? <span className="text-danger text-2xs">{error.message}</span> : null}
    </section>
  );
}

const inputClass =
  'rounded-md border border-border-subtle bg-surface px-2 py-1 text-primary text-xs outline-none focus:border-border-accent';

const textButton =
  'rounded px-1.5 py-0.5 text-2xs text-tertiary transition-colors duration-fast ease-out hover:bg-hover hover:text-primary disabled:opacity-40';
