'use client';

import { PRIORITY_LABEL } from '@/lib/work-items';
import type { MemberSummary, Priority } from '@/lib/work-items';
import { cn } from '@sprintwire/ui';
import { useEffect, useRef, useState } from 'react';

/**
 * What is on the board, narrowed.
 *
 * A board with two hundred items and no way to cut it down is a board people
 * read once. Everything here is a *server* filter rather than a client one:
 * the query already takes `assigneeIds`, `priorities` and `search`, so
 * narrowing fetches less instead of hiding what was already fetched — which is
 * the difference at the size where it matters, and also what makes the counts
 * on the columns true rather than "true of the first two hundred".
 *
 * Search is debounced, because it goes to Postgres full-text on every change
 * and nobody wants a query per keystroke on a shared instance.
 */

export interface BoardFilter {
  search: string;
  assigneeIds: string[];
  priorities: Priority[];
}

export const EMPTY_FILTER: BoardFilter = { search: '', assigneeIds: [], priorities: [] };

export function isFiltered(filter: BoardFilter): boolean {
  return (
    filter.search.trim().length > 0 || filter.assigneeIds.length > 0 || filter.priorities.length > 0
  );
}

const PRIORITIES: Priority[] = ['urgent', 'high', 'medium', 'low', 'none'];

export function BoardFilters({
  value,
  onChange,
  members,
  right,
}: {
  value: BoardFilter;
  onChange: (next: BoardFilter) => void;
  members: MemberSummary[];
  /** Anything the caller wants on the right of the same bar — saved views. */
  right?: React.ReactNode;
}) {
  // The field is local and the filter is debounced off it, so typing stays
  // responsive while the query does not run five times a word.
  const [draft, setDraft] = useState(value.search);
  const committed = useRef(value.search);

  useEffect(() => {
    // A view being applied changes the search from outside; the field has to
    // follow, or the box says one thing and the board shows another.
    if (value.search !== committed.current) {
      committed.current = value.search;
      setDraft(value.search);
    }
  }, [value.search]);

  useEffect(() => {
    if (draft === committed.current) return;
    const timer = setTimeout(() => {
      committed.current = draft;
      onChange({ ...value, search: draft });
    }, 250);
    return () => clearTimeout(timer);
  }, [draft, value, onChange]);

  const toggleAssignee = (userId: string) => {
    const next = value.assigneeIds.includes(userId)
      ? value.assigneeIds.filter((id) => id !== userId)
      : [...value.assigneeIds, userId];
    onChange({ ...value, assigneeIds: next });
  };

  const togglePriority = (priority: Priority) => {
    const next = value.priorities.includes(priority)
      ? value.priorities.filter((entry) => entry !== priority)
      : [...value.priorities, priority];
    onChange({ ...value, priorities: next });
  };

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-border-subtle border-b px-4 py-1.5">
      <label className="relative flex items-center">
        <span className="sr-only">Filter by words in the title</span>
        <SearchGlyph />
        <input
          className={cn(
            'w-44 rounded-md border border-border-subtle bg-surface py-1 pr-2 pl-7',
            'text-primary text-xs outline-none transition-colors duration-fast ease-out',
            'placeholder:text-disabled focus:border-border-accent',
          )}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Filter"
          value={draft}
        />
      </label>

      <Dropdown
        count={value.assigneeIds.length}
        label="Assignee"
        options={members.map((member) => ({ id: member.userId, label: member.name }))}
        selected={value.assigneeIds}
        onToggle={toggleAssignee}
      />

      <Dropdown
        count={value.priorities.length}
        label="Priority"
        options={PRIORITIES.map((priority) => ({
          id: priority,
          label: PRIORITY_LABEL[priority],
        }))}
        selected={value.priorities}
        onToggle={(id) => togglePriority(id as Priority)}
      />

      {isFiltered(value) ? (
        <button
          className="rounded-md px-1.5 py-1 text-2xs text-tertiary transition-colors duration-fast ease-out hover:text-danger"
          onClick={() => {
            committed.current = '';
            setDraft('');
            onChange(EMPTY_FILTER);
          }}
          type="button"
        >
          Clear
        </button>
      ) : null}

      <span className="flex-1" />
      {right}
    </div>
  );
}

/** A checklist behind a button, because these filters are all "any of". */
function Dropdown({
  label,
  options,
  selected,
  count,
  onToggle,
}: {
  label: string;
  options: Array<{ id: string; label: string }>;
  selected: string[];
  count: number;
  onToggle: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div className="relative" ref={root}>
      <button
        aria-expanded={open}
        className={cn(
          'flex items-center gap-1 rounded-md border px-2 py-1 text-2xs',
          'transition-colors duration-fast ease-out',
          count > 0
            ? 'border-border-accent bg-accent-subtle text-accent-subtle-text'
            : 'border-border-subtle text-secondary hover:text-primary',
        )}
        onClick={() => setOpen((value) => !value)}
        type="button"
      >
        {label}
        {count > 0 ? <span className="font-mono tabular-nums">{count}</span> : null}
      </button>

      {open ? (
        <div
          className={cn(
            'absolute top-[calc(100%+4px)] left-0 z-40 max-h-64 w-52 overflow-y-auto',
            'rounded-lg border border-border-subtle bg-surface-raised p-1 shadow-lg',
          )}
        >
          {options.length === 0 ? (
            <p className="px-2 py-1.5 text-tertiary text-xs">Nothing to filter by.</p>
          ) : (
            options.map((option) => (
              <button
                className={cn(
                  'flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs',
                  'transition-colors duration-fast ease-out hover:bg-hover',
                  selected.includes(option.id) ? 'text-primary' : 'text-secondary',
                )}
                key={option.id}
                onClick={() => onToggle(option.id)}
                type="button"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'flex size-3.5 shrink-0 items-center justify-center rounded border',
                    selected.includes(option.id)
                      ? 'border-accent bg-accent text-on-accent'
                      : 'border-border-default',
                  )}
                >
                  {selected.includes(option.id) ? <Tick /> : null}
                </span>
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}

function Tick() {
  return (
    <svg aria-hidden="true" fill="none" height="9" viewBox="0 0 12 12" width="9">
      <path
        d="m2.5 6.2 2.4 2.4L9.5 3.9"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </svg>
  );
}

function SearchGlyph() {
  return (
    <svg
      aria-hidden="true"
      className="pointer-events-none absolute left-2 text-tertiary"
      fill="none"
      height="12"
      stroke="currentColor"
      strokeLinecap="round"
      strokeWidth="1.7"
      viewBox="0 0 20 20"
      width="12"
    >
      <circle cx="8.9" cy="8.9" r="5.3" />
      <path d="m12.9 12.9 3.4 3.4" />
    </svg>
  );
}
