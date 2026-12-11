'use client';

import { MOVE } from '@/lib/motion';
import { trpc } from '@/lib/trpc';
import { MagnifyingGlass } from '@phosphor-icons/react';
import { cn } from '@stoop/ui';
import { m } from 'motion/react';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';

type Hit = {
  kind: 'document' | 'message' | 'channel';
  id: string;
  title: string;
  detail: string | null;
  href: string;
};

const KIND_LABEL: Record<Hit['kind'], string> = {
  document: 'Doc',
  message: 'Message',
  channel: 'Channel',
};

/**
 * One field for the whole product.
 *
 * One query reaches channels, messages and documents at once, ranked
 * together. A product whose docs are a separate service cannot put that behind
 * one keystroke.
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

  // Search by meaning is asked for, not typed into: every question is a call to
  // the workspace's embedding provider, so it runs on Shift+Enter or the button
  // and never per keystroke. Its answer stands until the query changes.
  const meaning = trpc.ai.searchByMeaning.useMutation();
  const [meaningFor, setMeaningFor] = useState<string | null>(null);
  const askedMeaning = meaningFor !== null && meaningFor === debounced;
  const showingMeaning = askedMeaning && meaning.data?.available === true;

  const hits: Hit[] = useMemo(
    () => (showingMeaning ? (meaning.data?.hits ?? []) : (results.data?.hits ?? [])),
    [showingMeaning, meaning.data, results.data],
  );

  useEffect(() => {
    if (open) {
      setQuery('');
      setActive(0);
      setMeaningFor(null);
    }
  }, [open]);

  useEffect(() => {
    setActive(0);
  }, []);

  // The browser's modal dialog: the page behind is inert and Tab stays
  // inside. Closing (Escape, the backdrop, a result) hands focus back to what
  // opened it, the search box in the top bar or wherever ⌘K was pressed.
  const dialog = useRef<HTMLDialogElement>(null);
  // Taken once, as it first renders: an effect re-run (React's development
  // double run) would otherwise read focus from inside the dialog.
  const [opener] = useState(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  useEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    if (!element.open) element.showModal();
    field.current?.focus();
    return () => {
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open, opener]);

  if (!open) return null;

  function searchByMeaning() {
    const question = query.trim();
    if (!workspaceId || !question || meaning.isPending) return;
    setDebounced(question);
    setMeaningFor(question);
    setActive(0);
    meaning.mutate({ workspaceId, q: question });
  }

  function go(hit: Hit | undefined) {
    if (!hit) return;
    onClose();
    router.push(hit.href);
  }

  return (
    <dialog
      aria-label="Search"
      // Escape arrives as `cancel`, from anywhere inside, not only the box.
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      // A press on the backdrop lands on the dialog element itself.
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      ref={dialog}
      className={cn(
        'mx-auto mt-[12vh] w-[min(36rem,calc(100vw-2rem))] overflow-hidden rounded-xl border border-border-subtle p-0',
        // Opens from 98% with a fade (120 ms): it arrives, it doesn't pop.
        'animate-open bg-surface-raised text-primary shadow-xl backdrop:animate-fade backdrop:bg-overlay',
      )}
    >
      <div className="flex items-center gap-2 border-border-subtle border-b px-3">
        <SearchIcon />
        <input
          ref={field}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setMeaningFor(null);
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setActive((index) => Math.min(index + 1, hits.length - 1));
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault();
              setActive((index) => Math.max(index - 1, 0));
            }
            if (event.key === 'Enter' && event.shiftKey) {
              event.preventDefault();
              searchByMeaning();
              return;
            }
            if (event.key === 'Enter') {
              event.preventDefault();
              go(hits[active]);
            }
          }}
          placeholder="Search messages, channels and docs"
          aria-label="Search"
          className="h-11 flex-1 bg-transparent text-primary text-sm placeholder:text-tertiary focus:outline-none"
        />
      </div>

      <div className="max-h-80 overflow-y-auto p-1">
        {debounced.length === 0 ? (
          <div className="flex flex-col items-center gap-3 px-3 py-6 text-center">
            <p className="text-tertiary text-xs">
              Type to search across everything in this workspace.
            </p>
            <div className="flex flex-col items-center gap-1.5">
              <p className="text-[11px] text-tertiary">Narrow to messages</p>
              <div className="flex flex-wrap justify-center gap-1.5">
                {MODIFIER_EXAMPLES.map((example) => (
                  <button
                    className="rounded-md border border-border-subtle bg-surface px-1.5 py-0.5 font-mono text-[11px] text-secondary transition-colors duration-fast ease-out hover:bg-hover hover:text-primary"
                    key={example}
                    // Typed in for you, ready to finish — `from:@` and a name.
                    onClick={() => {
                      setQuery(`${example} `);
                      field.current?.focus();
                    }}
                    type="button"
                  >
                    {example}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : askedMeaning && meaning.isPending ? (
          <p className="px-3 py-6 text-center text-tertiary text-xs">Searching by meaning…</p>
        ) : askedMeaning && meaning.error ? (
          <p className="px-3 py-6 text-center text-danger text-xs">{meaning.error.message}</p>
        ) : askedMeaning && meaning.data && !meaning.data.available ? (
          <p className="px-3 py-6 text-center text-tertiary text-xs">
            {meaning.data.reason === 'no_embedding_key'
              ? 'Search by meaning needs a key that can make embeddings. An admin can add one in Settings → AI.'
              : 'Search by meaning is not set up on this server.'}
          </p>
        ) : !showingMeaning && results.isLoading ? (
          <p className="px-3 py-6 text-center text-tertiary text-xs">Searching…</p>
        ) : !showingMeaning && results.isError && !results.data ? (
          // A failed search is not "Nothing matches".
          <p className="px-3 py-6 text-center text-secondary text-xs" role="alert">
            Couldn’t search just now.{' '}
            <button
              className="font-semibold text-link hover:underline"
              onClick={() => void results.refetch()}
              type="button"
            >
              Try again
            </button>
          </p>
        ) : hits.length === 0 ? (
          <p className="px-3 py-6 text-center text-tertiary text-xs">
            {showingMeaning
              ? 'Nothing close in meaning. If nothing has been indexed yet, an admin can do it in Settings → AI.'
              : `Nothing matches “${debounced}”.`}
          </p>
        ) : (
          <ul>
            {!showingMeaning && (results.data?.filters.length ?? 0) > 0 ? (
              <li
                aria-label="Understood as"
                className="flex flex-wrap items-center gap-1.5 px-2 pt-1 pb-2 text-[11px] text-tertiary"
              >
                <span>Messages</span>
                {results.data?.filters.map((filter) => (
                  <span
                    className="rounded-full bg-muted px-2 py-0.5 font-medium text-secondary"
                    key={`${filter.key}:${filter.value}`}
                  >
                    {describeFilter(filter)}
                  </span>
                ))}
              </li>
            ) : null}
            {hits.map((hit, index) => (
              <li key={`${hit.kind}:${hit.id}`}>
                <button
                  type="button"
                  data-active={index === active ? '' : undefined}
                  aria-current={index === active ? 'true' : undefined}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => go(hit)}
                  className={cn(
                    'relative isolate flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left',
                    'transition-colors duration-fast ease-out',
                    index !== active && 'hover:bg-hover',
                  )}
                >
                  {/*
                      One highlight that slides from row to row (120 ms) as the
                      arrow keys or the mouse move, so the eye follows the
                      selection instead of hunting for it.
                    */}
                  {index === active ? (
                    <m.span
                      aria-hidden="true"
                      className="absolute inset-0 -z-10 rounded-md bg-selected"
                      layoutId="palette-active"
                      transition={MOVE}
                    />
                  ) : null}
                  <span className="w-14 shrink-0 label-caps">{KIND_LABEL[hit.kind]}</span>
                  <span className="min-w-0 flex-1 truncate text-primary text-sm">{hit.title}</span>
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
        <span className="flex-1" />
        <button
          className="rounded px-1.5 py-0.5 text-2xs text-tertiary transition-colors duration-fast ease-out hover:bg-hover hover:text-primary disabled:opacity-40"
          disabled={!workspaceId || !query.trim() || meaning.isPending}
          onClick={searchByMeaning}
          type="button"
        >
          {showingMeaning ? 'Showing results by meaning' : 'Search by meaning'}{' '}
          <kbd className="font-mono">⇧↵</kbd>
        </button>
      </div>
    </dialog>
  );
}

function SearchIcon() {
  return <MagnifyingGlass aria-hidden="true" className="shrink-0 text-tertiary" size={16} />;
}

/** Shown in the empty palette; each one is typed into the box when clicked. */
const MODIFIER_EXAMPLES = ['from:@', 'in:#', 'has:link', 'has:file', 'before:', 'after:'];

/** "from ada", "in #engineering", "has a link", "after 2026-09-01". */
function describeFilter(filter: { key: string; value: string }): string {
  if (filter.key === 'from') return `from ${filter.value}`;
  if (filter.key === 'in') return `in #${filter.value}`;
  if (filter.key === 'has') return filter.value === 'link' ? 'has a link' : 'has a file';
  return `${filter.key} ${filter.value}`;
}
