'use client';

import { EMOJI_BY_SHORTCODE, EMOJI_GROUPS, searchEmoji } from '@/lib/chat/emoji';
import { useRecentEmoji } from '@/lib/chat/emoji-recents';
import { cn } from '@stoop/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const WIDTH = 288;
const HEIGHT = 320;
const GUTTER = 8;

/**
 * Everything you can react with, rather than the three that fit on a hover row.
 *
 * Opens on a click, closes on Escape, on an outside click, and on choosing —
 * a picker that stays open after a choice is one people close by clicking
 * somewhere they did not mean to click.
 *
 * The search field takes focus on open, because the fastest path to `:shipit:`
 * is typing it, and a grid you have to reach for the mouse to use is slower
 * than the three buttons it replaced.
 */
export function EmojiPicker({
  anchor,
  onPick,
  onClose,
}: {
  /** The button this opened from. Position is computed off its rect. */
  anchor: HTMLElement | null;
  onPick: (shortcode: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const { recents, record } = useRecentEmoji();
  const pick = (shortcode: string) => {
    record(shortcode);
    onPick(shortcode);
  };
  const recentEntries = recents
    .filter((code) => code in EMOJI_BY_SHORTCODE)
    .slice(0, 16)
    .map((code) => [code, EMOJI_BY_SHORTCODE[code] ?? ''] as [string, string]);
  const root = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);

  // Not on a phone: focusing the search raised the letters keyboard over the
  // picker, replacing the emoji the person came to tap (found Dec 3).
  useEffect(() => {
    if (window.matchMedia('(pointer: coarse)').matches) return;
    field.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    function onPointerDown(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) onClose();
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        // Stopped here so Escape closes the picker without also closing
        // whatever it opened over.
        event.stopPropagation();
        onClose();
      }
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [onClose]);

  const results = useMemo(() => (query.trim() ? searchEmoji(query) : null), [query]);

  /**
   * Portalled to the body, positioned from the anchor's rect.
   *
   * A timeline scrolls, and `overflow-y: auto` clips absolutely-positioned
   * children — so an in-flow picker is cut off for exactly the messages people
   * react to most, the ones at the bottom. Flipping above the anchor when
   * there is no room below, and clamping to the viewport, is the rest of it.
   */
  const rect = anchor?.getBoundingClientRect();
  if (!rect) return null;

  const below = window.innerHeight - rect.bottom > HEIGHT + GUTTER;
  const top = below ? rect.bottom + GUTTER : Math.max(GUTTER, rect.top - HEIGHT - GUTTER);
  const left = Math.min(Math.max(GUTTER, rect.right - WIDTH), window.innerWidth - WIDTH - GUTTER);

  return createPortal(
    <div
      className={cn(
        'fixed z-50 w-72 overflow-hidden rounded-lg',
        'border border-border-subtle bg-surface-raised shadow-lg',
      )}
      ref={root}
      style={{ top, left }}
    >
      <div className="border-border-subtle border-b p-2">
        <input
          aria-label="Search emoji"
          className={cn(
            'h-7 w-full rounded-md border border-border-subtle bg-surface px-2',
            'text-primary text-sm placeholder:text-disabled',
          )}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search — thumbsup, ship, fire"
          ref={field}
          value={query}
        />
      </div>

      <div className="max-h-64 overflow-y-auto p-1">
        {results ? (
          results.length > 0 ? (
            <Grid entries={results} onPick={pick} />
          ) : (
            <p className="px-2 py-3 text-center text-tertiary text-xs">
              Nothing matches “{query.trim()}”. Any shortcode still works from the API.
            </p>
          )
        ) : (
          <>
            {recentEntries.length > 0 ? (
              <div>
                <p className="px-1.5 pt-2 pb-1 font-semibold text-2xs text-tertiary uppercase tracking-caps">
                  Recently used
                </p>
                <Grid entries={recentEntries} onPick={pick} />
              </div>
            ) : null}
            {EMOJI_GROUPS.map((group) => (
              <div key={group.name}>
                <p className="px-1.5 pt-2 pb-1 font-semibold text-2xs text-tertiary uppercase tracking-caps">
                  {group.name}
                </p>
                <Grid
                  entries={group.emoji.map((entry) => [...entry] as [string, string])}
                  onPick={pick}
                />
              </div>
            ))}
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

function Grid({
  entries,
  onPick,
}: {
  entries: Array<[string, string]>;
  onPick: (shortcode: string) => void;
}) {
  return (
    <div className="grid grid-cols-8 gap-0.5">
      {entries.map(([shortcode, glyph]) => (
        <button
          aria-label={shortcode}
          className={cn(
            'flex h-8 w-8 items-center justify-center rounded-md text-base',
            'transition-colors duration-fast ease-out hover:bg-hover',
          )}
          key={shortcode}
          onClick={() => onPick(shortcode)}
          // The shortcode is what a person searched for and what the API
          // stores, so it is what the tooltip says.
          title={`:${shortcode}:`}
          type="button"
        >
          <span aria-hidden="true">{glyph}</span>
        </button>
      ))}
    </div>
  );
}
