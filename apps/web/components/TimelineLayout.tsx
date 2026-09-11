'use client';

import { StateDot } from '@/components/StateDot';
import { ItemLink } from '@/components/work-item/ItemLink';
import {
  type CalendarDate,
  addDays,
  compare,
  daysBetween,
  formatDay,
  isCalendarDate,
  today,
} from '@/lib/dates';
import type { ProjectDetail, WorkItemView } from '@/lib/work-items';
import { cn } from '@sprintwire/ui';
import { useMemo } from 'react';

/**
 * Work items as bars across the dates they span.
 *
 * ## The window is derived, not chosen
 *
 * A timeline that always shows "the next three months" is empty for a project
 * that finished last quarter and useless for one planned a year out. The range
 * here is the span of the work itself, padded a little, so the view fits what
 * exists rather than making the work fit the view.
 *
 * ## An item with one date is not an error
 *
 * Plenty of work has a deadline and no start, or a start and no end. Those are
 * drawn as a marker on the day that is known rather than being dropped or given
 * an invented duration — a bar from a start date to "today" would be a claim
 * about the work that nobody made.
 */

export interface TimelineLayoutProps {
  project: ProjectDetail;
  items: WorkItemView[];
}

interface Row {
  item: WorkItemView;
  from: CalendarDate;
  to: CalendarDate;
  /** True when only one end is known, and the bar is really a marker. */
  single: boolean;
}

export function TimelineLayout({ project, items }: TimelineLayoutProps) {
  const now = today();

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];

    for (const item of items) {
      const start = isCalendarDate(item.startDate) ? item.startDate : undefined;
      const target = isCalendarDate(item.targetDate) ? item.targetDate : undefined;
      if (!start && !target) continue;

      const from = start ?? (target as CalendarDate);
      const to = target ?? (start as CalendarDate);

      // A start after its target is bad data, not a negative-width bar. Drawing
      // it in the order given keeps the row visible so somebody can see the
      // mistake and fix it.
      const ordered = compare(from, to) <= 0 ? { from, to } : { from: to, to: from };
      out.push({ item, ...ordered, single: !start || !target });
    }

    return out.sort((a, b) => compare(a.from, b.from));
  }, [items]);

  const undated = items.length - rows.length;

  const window = useMemo(() => {
    if (rows.length === 0) return { start: now, days: 30 };

    let earliest = rows[0]?.from as CalendarDate;
    let latest = rows[0]?.to as CalendarDate;
    for (const row of rows) {
      if (compare(row.from, earliest) < 0) earliest = row.from;
      if (compare(row.to, latest) > 0) latest = row.to;
    }

    // A few days of air on each side, so a bar that starts on the first day is
    // not flush against the edge and unreadable.
    const start = addDays(earliest, -3);
    const days = Math.max(daysBetween(start, latest) + 4, 14);
    return { start, days };
  }, [rows, now]);

  const stateById = useMemo(
    () => new Map(project.states.map((state) => [state.id, state])),
    [project.states],
  );

  if (rows.length === 0) {
    return (
      <section aria-label="Timeline" className="px-4 pb-10">
        <p className="text-secondary text-sm">
          Nothing here has a start or target date yet, so there is no timeline to draw.
        </p>
      </section>
    );
  }

  /** Where a day sits across the window, as a percentage. */
  const offset = (date: CalendarDate) => (daysBetween(window.start, date) / window.days) * 100;

  return (
    <section aria-label="Timeline" className="flex min-w-0 flex-col gap-3 px-4 pb-10">
      <div className="overflow-x-auto rounded-lg border border-border-subtle bg-surface">
        <div className="min-w-[48rem]">
          <ol className="flex flex-col">
            {rows.map((row) => {
              const left = offset(row.from);
              // Inclusive of both ends: a task from Monday to Monday lasts a
              // day, not nothing.
              const width = ((daysBetween(row.from, row.to) + 1) / window.days) * 100;

              return (
                <li
                  key={row.item.id}
                  className="flex items-center gap-3 border-border-subtle border-b px-3 py-2 last:border-b-0"
                >
                  <span className="flex w-56 shrink-0 items-center gap-1.5">
                    <StateDot group={stateById.get(row.item.stateId ?? '')?.group ?? 'backlog'} />
                    <ItemLink
                      className="truncate text-primary text-sm hover:underline"
                      id={row.item.id}
                    >
                      {row.item.title}
                    </ItemLink>
                  </span>

                  <span className="relative h-5 min-w-0 flex-1 rounded bg-subtle">
                    {/* Today, so a bar can be read as late or not. */}
                    {compare(now, window.start) >= 0 &&
                    daysBetween(window.start, now) <= window.days ? (
                      <span
                        aria-hidden="true"
                        className="absolute top-0 bottom-0 w-px bg-accent"
                        style={{ left: `${offset(now)}%` }}
                      />
                    ) : null}

                    <span
                      title={
                        row.single
                          ? formatDay(row.from)
                          : `${formatDay(row.from)} → ${formatDay(row.to)}`
                      }
                      className={cn(
                        'absolute top-0.5 bottom-0.5 rounded',
                        row.single ? 'bg-tertiary' : 'bg-accent',
                      )}
                      style={{
                        left: `${left}%`,
                        // A single-date marker is drawn narrow rather than as a
                        // one-day bar, so it does not read as a duration
                        // somebody planned.
                        width: row.single ? '0.5rem' : `${Math.max(width, 1)}%`,
                      }}
                    />
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      </div>

      {undated > 0 ? (
        <p className="text-secondary text-sm">
          {undated} {undated === 1 ? 'item has' : 'items have'} no dates and so cannot be placed on
          a timeline.
        </p>
      ) : null}
    </section>
  );
}
