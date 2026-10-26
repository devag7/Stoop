'use client';

import { ItemLink } from '@/components/work-item/ItemLink';
import { StateDot } from '@/components/work-item/StateDot';
import {
  type CalendarDate,
  addDays,
  compare,
  daysBetween,
  formatDay,
  isCalendarDate,
  monthName,
  parts,
  today,
} from '@/lib/dates';
import { type ProjectDetail, STATE_BG, type StateGroup, type WorkItemView } from '@/lib/work-items';
import { cn } from '@sprintwire/ui';
import { useMemo } from 'react';

/**
 * Work items as bars across the dates they span.
 *
 * ## The window is derived, not chosen
 *
 * A timeline that always shows "the next three months" is empty for a project
 * that finished last quarter and useless for one planned a year out. The range
 * here is the span of the work itself, padded a little and snapped to whole
 * weeks, so the view fits what exists and the axis reads in the weeks people
 * plan in.
 *
 * ## An item with one date is not an error
 *
 * Plenty of work has a deadline and no start, or a start and no end. Those are
 * drawn as a diamond on the day that is known rather than being dropped or
 * given an invented duration — a bar from a start date to "today" would be a
 * claim about the work that nobody made.
 */

export interface TimelineLayoutProps {
  project: ProjectDetail;
  items: WorkItemView[];
}

interface Row {
  item: WorkItemView;
  group: StateGroup;
  from: CalendarDate;
  to: CalendarDate;
  /** Which end is known, when only one is. */
  single: 'start' | 'due' | null;
}

/** Width of the task column, shared by the axis and every row. */
const LABEL_WIDTH = 'w-64';

export function TimelineLayout({ project, items }: TimelineLayoutProps) {
  const now = today();

  const stateById = useMemo(
    () => new Map(project.states.map((state) => [state.id, state])),
    [project.states],
  );

  const { rows, undated } = useMemo(() => {
    const out: Row[] = [];
    const missing: WorkItemView[] = [];

    for (const item of items) {
      const start = isCalendarDate(item.startDate) ? item.startDate : undefined;
      const target = isCalendarDate(item.targetDate) ? item.targetDate : undefined;
      if (!start && !target) {
        missing.push(item);
        continue;
      }

      const from = start ?? (target as CalendarDate);
      const to = target ?? (start as CalendarDate);
      // A start after its target is bad data, not a negative-width bar. Drawing
      // it in the order given keeps the row visible so somebody can see the
      // mistake and fix it.
      const ordered = compare(from, to) <= 0 ? { from, to } : { from: to, to: from };
      out.push({
        item,
        group: stateById.get(item.stateId ?? '')?.group ?? 'backlog',
        ...ordered,
        single: !target ? 'start' : !start ? 'due' : null,
      });
    }

    return { rows: out.sort((a, b) => compare(a.from, b.from)), undated: missing };
  }, [items, stateById]);

  const window = useMemo(() => {
    if (rows.length === 0) return { start: mondayOf(now), weeks: 4 };

    let earliest = rows[0]?.from as CalendarDate;
    let latest = rows[0]?.to as CalendarDate;
    for (const row of rows) {
      if (compare(row.from, earliest) < 0) earliest = row.from;
      if (compare(row.to, latest) > 0) latest = row.to;
    }

    // A couple of days of air before the first bar and room after the last for
    // its date label, then out to whole weeks.
    const start = mondayOf(addDays(earliest, -2));
    const weeks = Math.max(4, Math.ceil((daysBetween(start, latest) + 1 + 4) / 7));
    return { start, weeks };
  }, [rows, now]);

  const days = window.weeks * 7;
  const weekStarts = Array.from({ length: window.weeks }, (_, index) =>
    addDays(window.start, index * 7),
  );
  /** Where the start of a day sits across the window, as a percentage. */
  const offset = (date: CalendarDate) => (daysBetween(window.start, date) / days) * 100;
  const dayWidth = 100 / days;
  const todayVisible = compare(now, window.start) >= 0 && daysBetween(window.start, now) < days;

  return (
    <section aria-label="Timeline" className="flex min-w-0 flex-col gap-4 px-5 pb-10">
      {rows.length === 0 ? (
        <div className="rounded-xl border border-border-subtle border-dashed bg-surface px-5 py-8 text-center">
          <p className="font-bold text-primary text-sm">Nothing is scheduled yet</p>
          <p className="mt-1 text-secondary text-xs">
            Give a task a start or due date and it appears here on a calendar of weeks.
          </p>
        </div>
      ) : (
        <div className="scroll-x rounded-xl border border-border-subtle bg-surface">
          <div style={{ minWidth: `${16 + window.weeks * 7}rem` }}>
            <div className="flex border-border-subtle border-b bg-subtle">
              <div
                className={cn(
                  'label-caps shrink-0 border-border-subtle border-r px-4 py-2.5',
                  LABEL_WIDTH,
                )}
              >
                Task
              </div>
              <div className="relative flex flex-1">
                {weekStarts.map((week) => (
                  <div
                    className="flex-1 border-border-subtle border-r px-2 py-2.5 font-bold text-[11px] text-tertiary last:border-r-0"
                    key={week}
                  >
                    {shortDay(week)}
                  </div>
                ))}
              </div>
            </div>

            <ol>
              {rows.map((row) => {
                const left = offset(row.from);
                // Inclusive of both ends: a task from Monday to Monday lasts a
                // day, not nothing.
                const width = (daysBetween(row.from, row.to) + 1) * dayWidth;
                const range = row.single
                  ? `${row.single === 'start' ? 'Starts' : 'Due'} ${formatDay(row.from)}`
                  : `${formatDay(row.from)} to ${formatDay(row.to)}`;

                return (
                  <li
                    className="flex min-h-[46px] border-border-subtle border-b transition-colors duration-fast ease-out last:border-b-0 hover:bg-hover"
                    key={row.item.id}
                  >
                    <div
                      className={cn(
                        'flex shrink-0 items-center gap-2 border-border-subtle border-r px-4 py-2',
                        LABEL_WIDTH,
                      )}
                    >
                      <StateDot group={row.group} />
                      <ItemLink
                        className="min-w-0 truncate font-bold text-[13px] text-primary hover:underline"
                        id={row.item.id}
                      >
                        {row.item.title}
                      </ItemLink>
                    </div>

                    <div className="relative flex-1 overflow-hidden">
                      <div aria-hidden="true" className="absolute inset-0 flex">
                        {weekStarts.map((week) => (
                          <span
                            className="flex-1 border-border-subtle border-r last:border-r-0"
                            key={week}
                          />
                        ))}
                      </div>

                      {todayVisible ? (
                        <span
                          aria-hidden="true"
                          className="absolute top-0 bottom-0 w-0.5 bg-danger opacity-60"
                          style={{ left: `${offset(now) + dayWidth / 2}%` }}
                        />
                      ) : null}

                      {row.single ? (
                        <span
                          aria-hidden="true"
                          className={cn(
                            'absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[2px]',
                            STATE_BG[row.group],
                          )}
                          style={{ left: `${left + dayWidth / 2}%` }}
                          title={range}
                        />
                      ) : (
                        <span
                          aria-hidden="true"
                          className={cn(
                            'absolute top-1/2 h-6 -translate-y-1/2 rounded-md shadow-xs',
                            STATE_BG[row.group],
                            row.group === 'cancelled' && 'opacity-50',
                          )}
                          style={{ left: `${left}%`, width: `${width}%`, minWidth: '0.75rem' }}
                          title={range}
                        />
                      )}

                      <span
                        className="absolute top-1/2 -translate-y-1/2 whitespace-nowrap font-bold text-[11px] text-tertiary"
                        style={{
                          left: row.single
                            ? `calc(${left + dayWidth / 2}% + 12px)`
                            : `calc(${left + width}% + 8px)`,
                        }}
                      >
                        <span className="sr-only">{range}</span>
                        <span aria-hidden="true">
                          {row.single === 'start' ? `from ${shortDay(row.to)}` : shortDay(row.to)}
                        </span>
                      </span>
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>
        </div>
      )}

      {undated.length > 0 ? (
        <div className="rounded-xl border border-border-subtle bg-surface p-4">
          <h2 className="label-caps">Not scheduled · {undated.length}</h2>
          <p className="mt-1 text-secondary text-xs">
            These have no dates yet. Open one and set a start or due date to place it above.
          </p>
          <ul className="mt-3 flex flex-wrap gap-1.5">
            {undated.map((item) => (
              <li key={item.id}>
                <ItemLink
                  className="flex max-w-72 items-center gap-1.5 rounded-md border border-border-subtle px-2 py-1 text-primary text-xs transition-colors duration-fast ease-out hover:bg-hover"
                  id={item.id}
                >
                  <StateDot group={stateById.get(item.stateId ?? '')?.group ?? 'backlog'} />
                  <span className="truncate">{item.title}</span>
                </ItemLink>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

/** The Monday on or before a date — weeks start on Monday on the axis. */
function mondayOf(date: CalendarDate): CalendarDate {
  const { year, month, day } = parts(date);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return addDays(date, -((weekday + 6) % 7));
}

function shortDay(date: CalendarDate): string {
  const { month, day } = parts(date);
  return `${monthName(month).slice(0, 3)} ${day}`;
}
