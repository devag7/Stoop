'use client';

import { trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';

type Hit = {
  kind: 'work_item' | 'document' | 'project' | 'message' | 'channel';
  id: string;
  title: string;
  detail: string | null;
  href: string;
};

const KIND_LABEL: Record<Hit['kind'], string> = {
  work_item: 'Task',
  document: 'Doc',
  project: 'Project',
  message: 'Message',
  channel: 'Channel',
};

/**
 * One field for the whole product.
 *
 * The palette is where a unified graph stops being an architecture argument
 * and becomes something a person can feel: one query reaches tasks, documents,
 * projects, channels and chat at once, ranked together. A product whose chat
 * is a separate service cannot put that behind one keystroke.
 *
 * Navigation-only, deliberately. A palette that also *acts* — creates, deletes,
 * assigns — needs a confirmation story for every verb it grows, and a
 * half-built one where some entries act and some navigate is worse than one
 * that only ever takes you somewhere.
 */
export function CommandPalette({
  workspaceId,
  open,
  onClose,
}: {
  workspaceId: string | undefined;
  open: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const field = useRef<HTMLInputElement>(null);

  // Debounced, because this is one keystroke to five tables and typing a word
  // would otherwise be five searches of which four are already stale.
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 150);
    return () => clearTimeout(timer);
  }, [query]);

  const results = trpc.search.query.useQuery(
    { workspaceId, q: debounced },
    { enabled: open && Boolean(workspaceId) && debounced.length > 0 },
  );

  const hits: Hit[] = useMemo(() => results.data?.hits ?? [], [results.data]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActive(0);
      field.current?.focus();
    }
  }, [open]);

  useEffect(() => {
    setActive(0);
  }, []);

  if (!open) return null;

  function go(hit: Hit | undefined) {
    if (!hit) return;
    onClose();
    router.push(hit.href);
  }

  return (
    <div
      className="fixed inset-0 z-100 flex items-start justify-center bg-overlay px-4 pt-[12vh]"
      // Clicking the backdrop closes. The dialog itself stops the event, so a
      // click inside never falls through to this.
      onMouseDown={onClose}
    >
      {/*
        A real `dialog` rather than a div wearing the role: it carries the
        semantics natively, and the backdrop above stays a plain element whose
        only job is the click-outside.
      */}
      <dialog
        open
        aria-label="Search"
        onMouseDown={(event) => event.stopPropagation()}
        className={cn(
          'w-full max-w-xl overflow-hidden rounded-xl border border-border-subtle p-0',
          'bg-surface-raised text-primary shadow-xl',
        )}
      >
        <div className="flex items-center gap-2 border-border-subtle border-b px-3">
          <SearchIcon />
          <input
            ref={field}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') return onClose();
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setActive((index) => Math.min(index + 1, hits.length - 1));
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault();
                setActive((index) => Math.max(index - 1, 0));
              }
              if (event.key === 'Enter') {
                event.preventDefault();
                go(hits[active]);
              }
            }}
            placeholder="Search tasks, docs, channels and messages"
            aria-label="Search"
            className="h-11 flex-1 bg-transparent text-primary text-sm placeholder:text-tertiary focus:outline-none"
          />
        </div>

        <div className="max-h-80 overflow-y-auto p-1">
          {debounced.length === 0 ? (
            <p className="px-3 py-6 text-center text-tertiary text-xs">
              Type to search across everything in this workspace.
            </p>
          ) : results.isLoading ? (
            <p className="px-3 py-6 text-center text-tertiary text-xs">Searching…</p>
          ) : hits.length === 0 ? (
            <p className="px-3 py-6 text-center text-tertiary text-xs">
              Nothing matches “{debounced}”.
            </p>
          ) : (
            <ul>
              {hits.map((hit, index) => (
                <li key={`${hit.kind}:${hit.id}`}>
                  <button
                    type="button"
                    onMouseEnter={() => setActive(index)}
                    onClick={() => go(hit)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left',
                      'transition-colors duration-fast ease-out',
                      index === active ? 'bg-selected' : 'hover:bg-hover',
                    )}
                  >
                    <span className="w-14 shrink-0 font-mono text-2xs text-tertiary uppercase tracking-caps">
                      {KIND_LABEL[hit.kind]}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-primary text-sm">
                      {hit.title}
                    </span>
                    {hit.detail ? (
                      <span className="shrink-0 truncate text-tertiary text-xs">{hit.detail}</span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex items-center gap-3 border-border-subtle border-t px-3 py-1.5 text-2xs text-tertiary">
          <span>
            <kbd className="font-mono">↑↓</kbd> to move
          </span>
          <span>
            <kbd className="font-mono">↵</kbd> to open
          </span>
          <span>
            <kbd className="font-mono">esc</kbd> to close
          </span>
        </div>
      </dialog>
    </div>
  );
}

function SearchIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      aria-hidden="true"
      className="shrink-0 text-tertiary"
    >
      <circle cx="6.25" cy="6.25" r="4.25" />
      <path d="m9.5 9.5 2.5 2.5" />
    </svg>
  );
}
