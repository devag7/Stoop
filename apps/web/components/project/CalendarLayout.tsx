'use client';

import { ItemLink } from '@/components/work-item/ItemLink';
import { StateDot } from '@/components/work-item/StateDot';
import {
  type CalendarDate,
  formatDay,
  isCalendarDate,
  isInMonth,
  monthGrid,
  monthName,
  parts,
  today,
} from '@/lib/dates';
import type { ProjectDetail, WorkItemView } from '@/lib/work-items';
import { cn } from '@sprintwire/ui';
import { useMemo, useState } from 'react';

/**
 * Work items on the month they are due.
 *
 * A calendar can only show what has a date, and the interesting design question
 * is what it does about everything else. Silently omitting them is the usual
 * answer and the wrong one: a board with forty items and a calendar showing six
 * reads as a broken calendar, and the person never learns that thirty-four items
 * have no target date. So the count is stated, plainly, under the grid.
 */

export interface CalendarLayoutProps {
  project: ProjectDetail;
  items: WorkItemView[];
}

export function CalendarLayout({ project, items }: CalendarLayoutProps) {
  const now = today();
  const [{ year, month }, setMonth] = useState(() => {
    const { year: y, month: m } = parts(now);
    return { year: y, month: m };
  });

  const grid = useMemo(() => monthGrid(year, month), [year, month]);

  const byDay = useMemo(() => {
    const map = new Map<CalendarDate, WorkItemView[]>();
    for (const item of items) {
      const due = item.targetDate;
      if (!isCalendarDate(due)) continue;
      const existing = map.get(due);
      if (existing) existing.push(item);
      else map.set(due, [item]);
    }
    return map;
  }, [items]);

  const undated = items.filter((item) => !isCalendarDate(item.targetDate)).length;
  const stateById = useMemo(
    () => new Map(project.states.map((state) => [state.id, state])),
    [project.states],
  );

  function shift(by: number) {
    setMonth((current) => {
      const next = current.month + by;
      if (next < 1) return { year: current.year - 1, month: 12 };
      if (next > 12) return { year: current.year + 1, month: 1 };
      return { year: current.year, month: next };
    });
  }

  return (
    <section aria-label="Calendar" className="flex min-w-0 flex-col gap-3 px-4 pb-10">
      <header className="flex items-center gap-2">
        <button
          type="button"
          aria-label="Previous month"
          onClick={() => shift(-1)}
          className="h-8 rounded-md border border-border-subtle px-2 text-secondary text-sm hover:bg-hover"
        >
          ←
        </button>
        <h2 className="min-w-48 font-display font-semibold text-lg text-primary">
          {monthName(month)} {year}
        </h2>
        <button
          type="button"
          aria-label="Next month"
          onClick={() => shift(1)}
          className="h-8 rounded-md border border-border-subtle px-2 text-secondary text-sm hover:bg-hover"
        >
          →
        </button>
      </header>

      <div className="grid grid-cols-7 gap-px overflow-hidden rounded-lg border border-border-subtle bg-border-subtle">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => (
          <div key={day} className="bg-surface px-2 py-1.5 text-center label-caps">
            {day}
          </div>
        ))}

        {grid.weeks.flat().map((day) => {
          const due = byDay.get(day) ?? [];
          const outside = !isInMonth(day, year, month);

          return (
            <div
              key={day}
              className={cn(
                'min-h-24 bg-surface p-1.5',
                outside && 'bg-subtle',
                day === now && 'ring-1 ring-accent ring-inset',
              )}
            >
              {/*
                The date, spelled out for anyone not reading the grid visually.
                A bare "3" in a `div` is announced as "3" with no idea which
                month it belongs to, and an `aria-label` on a plain `div` is not
                reliably announced at all — so the full date is real text, and
                the number is what is drawn.
              */}
              <span className="sr-only">
                {formatDay(day)}, {due.length} due
              </span>
              <span
                aria-hidden="true"
                className={cn(
                  'font-mono text-2xs',
                  day === now ? 'text-accent' : outside ? 'text-tertiary' : 'text-secondary',
                )}
              >
                {parts(day).day}
              </span>

              <ul className="mt-1 flex flex-col gap-1">
                {due.slice(0, 3).map((item) => (
                  <li
                    key={item.id}
                    title={item.title}
                    className="flex items-center gap-1 rounded bg-subtle px-1 py-0.5"
                  >
                    <StateDot group={stateById.get(item.stateId ?? '')?.group ?? 'backlog'} />
                    <ItemLink
                      className="truncate text-2xs text-primary hover:underline"
                      id={item.id}
                    >
                      {item.title}
                    </ItemLink>
                  </li>
                ))}
                {due.length > 3 ? (
                  <li className="px-1 text-2xs text-tertiary">+{due.length - 3} more</li>
                ) : null}
              </ul>
            </div>
          );
        })}
      </div>

      {/*
        Said out loud rather than left to be inferred. A calendar showing six of
        forty items reads as broken until you know why.
      */}
      {undated > 0 ? (
        <p className="text-secondary text-sm">
          {undated} {undated === 1 ? 'item has' : 'items have'} no target date and so cannot appear
          on a calendar.
        </p>
      ) : null}
    </section>
  );
}
