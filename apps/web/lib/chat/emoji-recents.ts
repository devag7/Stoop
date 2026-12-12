'use client';

import { useCallback, useEffect, useState } from 'react';

import { EMOJI_BY_SHORTCODE } from './emoji';

/**
 * Recently used emoji, kept in this browser.
 *
 * It does two jobs that are really one: the picker opens on what you reach for
 * most, and the quick reactions on a message (the first on its hover row, the
 * next two in its ⋯ menu) become *your*
 * three rather than everyone's. Both are the difference between a chat tool that
 * feels like it knows you and one that makes you search for the same emoji every
 * day.
 *
 * `localStorage`, guarded: a private window or blocked storage must leave the
 * defaults, not break the picker.
 */

const KEY = 'stp:emoji:recent';
const EVENT = 'stp:emoji-recent-changed';
const MAX = 16;

/** What the hover row offers before you have used anything. */
export const DEFAULT_QUICK_REACTIONS = ['thumbsup', 'eyes', 'tada'] as const;

/** Move `shortcode` to the front, once, capped. Pure, so the rule is testable. */
export function mergeRecent(recents: readonly string[], shortcode: string): string[] {
  return [shortcode, ...recents.filter((entry) => entry !== shortcode)].slice(0, MAX);
}

/**
 * The three quick reactions: your most recent, topped up with the defaults.
 * Anything not in the emoji map is skipped — an unknown shortcode has no glyph to
 * put on a button.
 */
export function quickReactions(recents: readonly string[]): string[] {
  const chosen = recents.filter((code) => code in EMOJI_BY_SHORTCODE).slice(0, 3);
  for (const fallback of DEFAULT_QUICK_REACTIONS) {
    if (chosen.length >= 3) break;
    if (!chosen.includes(fallback)) chosen.push(fallback);
  }
  return chosen;
}

function read(): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === 'string')
      : [];
  } catch {
    return [];
  }
}

export function useRecentEmoji(): { recents: string[]; record: (shortcode: string) => void } {
  const [recents, setRecents] = useState<string[]>([]);

  useEffect(() => {
    // After mount: the server render has no storage.
    const sync = () => setRecents(read());
    sync();
    window.addEventListener(EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const record = useCallback((shortcode: string) => {
    try {
      window.localStorage.setItem(KEY, JSON.stringify(mergeRecent(read(), shortcode)));
      window.dispatchEvent(new Event(EVENT));
    } catch {
      // Storage unavailable: the reaction still happens; only the memory is lost.
    }
  }, []);

  return { recents, record };
}
