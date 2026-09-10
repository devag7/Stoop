'use client';

import { type BoardFilter, EMPTY_FILTER, isFiltered } from '@/components/BoardFilters';
import type { LayoutKind } from '@/components/LayoutSwitcher';
import { trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import { useEffect, useRef, useState } from 'react';

/**
 * A filter, a layout, and a name for the pair.
 *
 * Without this, every person rebuilds "my unstarted urgent ones in this
 * project" from the filter bar every morning — which is the difference between
 * a tool you configure once and one you operate.
 *
 * `filters` is opaque to the server on purpose (see the view router), so the
 * shape below is this component's contract with itself. It is read
 * defensively: a view saved by an older build, or by the API, can hold
 * anything, and a board that throws because a stored filter has the wrong
 * shape is a board somebody can never open again.
 */

export interface SavedViewState {
  filter: BoardFilter;
  layout: LayoutKind;
}

export function SavedViews({
  workspaceId,
  projectId,
  filter,
  layout,
  onApply,
}: {
  workspaceId: string | undefined;
  projectId: string;
  filter: BoardFilter;
  layout: LayoutKind;
  onApply: (state: SavedViewState) => void;
}) {
  const utils = trpc.useUtils();
  const [open, setOpen] = useState(false);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const [applied, setApplied] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);

  const views = trpc.view.list.useQuery(
    { workspaceId, projectId },
    { enabled: Boolean(workspaceId) },
  );

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  const refresh = () => {
    void utils.view.list.invalidate();
  };

  const create = trpc.view.create.useMutation({
    onSuccess: (view) => {
      setName('');
      setNaming(false);
      setApplied(view.id);
      refresh();
    },
  });
  const remove = trpc.view.remove.useMutation({
    onSuccess: () => {
      setApplied(null);
      refresh();
    },
  });

  const items = views.data?.views ?? [];
  const current = items.find((view) => view.id === applied);

  return (
    <div className="relative" ref={root}>
      <button
        aria-expanded={open}
        className={cn(
          'flex items-center gap-1 rounded-md border px-2 py-1 text-2xs',
          'transition-colors duration-fast ease-out',
          current
            ? 'border-border-accent bg-accent-subtle text-accent-subtle-text'
            : 'border-border-subtle text-secondary hover:text-primary',
        )}
        onClick={() => setOpen((value) => !value)}
        type="button"
      >
        {current ? current.name : 'Views'}
        <Chevron />
      </button>

      {open ? (
        <div
          className={cn(
            'absolute top-[calc(100%+4px)] right-0 z-40 w-60 overflow-hidden rounded-lg',
            'border border-border-subtle bg-surface-raised p-1 shadow-lg',
          )}
        >
          {items.length === 0 ? (
            <p className="px-2 py-1.5 text-tertiary text-xs">No saved views yet.</p>
          ) : (
            items.map((view) => (
              <div className="group/view flex items-center" key={view.id}>
                <button
                  className={cn(
                    'min-w-0 flex-1 truncate rounded-md px-2 py-1 text-left text-xs',
                    'transition-colors duration-fast ease-out hover:bg-hover',
                    view.id === applied ? 'text-primary' : 'text-secondary',
                  )}
                  onClick={() => {
                    setApplied(view.id);
                    setOpen(false);
                    onApply({
                      filter: readFilter(view.filters),
                      layout: readLayout(view.layout),
                    });
                  }}
                  type="button"
                >
                  {view.name}
                  {view.isShared ? (
                    <span className="ml-1.5 text-2xs text-tertiary">shared</span>
                  ) : null}
                </button>
                <button
                  aria-label={`Delete the ${view.name} view`}
                  className="rounded px-1.5 text-2xs text-transparent transition-colors duration-fast ease-out group-hover/view:text-tertiary hover:!text-danger"
                  onClick={() => workspaceId && remove.mutate({ workspaceId, id: view.id })}
                  type="button"
                >
                  ×
                </button>
              </div>
            ))
          )}

          <div className="my-1 border-border-subtle border-t" />

          {naming ? (
            <form
              className="flex items-center gap-1 p-1"
              onSubmit={(event) => {
                event.preventDefault();
                if (!workspaceId || !name.trim()) return;
                create.mutate({
                  workspaceId,
                  projectId,
                  name: name.trim(),
                  layout,
                  filters: {
                    search: filter.search,
                    assigneeIds: filter.assigneeIds,
                    priorities: filter.priorities,
                  },
                  // Private by default. A view somebody made for themselves
                  // appearing in everyone's list is a surprise, and the reverse
                  // — sharing on purpose — is one click.
                  isShared: false,
                });
              }}
            >
              <input
                aria-label="Name for this view"
                className="min-w-0 flex-1 rounded-md border border-border-subtle bg-surface px-2 py-1 text-primary text-xs outline-none placeholder:text-disabled"
                maxLength={120}
                onChange={(event) => setName(event.target.value)}
                placeholder="My urgent ones"
                ref={(element) => element?.focus()}
                value={name}
              />
              <button
                className="rounded-md bg-accent px-2 py-1 font-medium text-2xs text-on-accent disabled:opacity-50"
                disabled={!name.trim() || create.isPending}
                type="submit"
              >
                Save
              </button>
            </form>
          ) : (
            <button
              className="w-full rounded-md px-2 py-1 text-left text-2xs text-secondary transition-colors duration-fast ease-out hover:bg-hover hover:text-primary disabled:opacity-50"
              // Nothing to save when nothing is narrowed: a view called
              // "everything" is the board.
              disabled={!isFiltered(filter)}
              onClick={() => setNaming(true)}
              type="button"
            >
              {isFiltered(filter)
                ? 'Save this filter as a view'
                : 'Narrow the board to save a view'}
            </button>
          )}

          {create.error ? (
            <p className="px-2 py-1 text-danger text-2xs">{create.error.message}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Read a stored filter without trusting it.
 *
 * The server keeps `filters` opaque, so this JSON can have been written by an
 * older build of this component or by the API. Anything unrecognised falls back
 * to "not filtered on", which degrades to showing more rather than to a board
 * that will not render.
 */
function readFilter(stored: unknown): BoardFilter {
  if (!stored || typeof stored !== 'object') return EMPTY_FILTER;
  const value = stored as Record<string, unknown>;

  return {
    search: typeof value.search === 'string' ? value.search : '',
    assigneeIds: strings(value.assigneeIds),
    priorities: strings(value.priorities) as BoardFilter['priorities'],
  };
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

const LAYOUTS = new Set<string>(['board', 'list', 'table', 'calendar', 'timeline']);

function readLayout(stored: unknown): LayoutKind {
  return typeof stored === 'string' && LAYOUTS.has(stored) ? (stored as LayoutKind) : 'board';
}

function Chevron() {
  return (
    <svg aria-hidden="true" fill="none" height="9" viewBox="0 0 16 16" width="9">
      <path
        d="m3.5 6 4.5 4.5L12.5 6"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.8"
      />
    </svg>
  );
}
