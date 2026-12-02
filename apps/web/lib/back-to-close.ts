'use client';

import { useEffect, useRef } from 'react';

/**
 * The phone's Back button closes an open panel instead of leaving the page.
 *
 * On Android, Back with the thread or the navigation drawer open used to
 * leave the channel altogether (found Dec 3). Opening now adds one history
 * entry at the same address, and Back pops it, which closes the panel.
 *
 * Closing it any other way (its X, the scrim, Escape) takes that entry back
 * off, but only while the address is still the one it was pushed at: a tap
 * on a link inside the panel has already moved on, and going back then would
 * undo the navigation the person just made.
 *
 * `enabled` limits it to the layouts where the panel covers the page.
 */
export function useBackToClose(open: boolean, close: () => void, enabled = true): void {
  const closeRef = useRef(close);
  closeRef.current = close;
  // The address the entry was pushed at, while one is on the stack.
  const pushedAt = useRef<string | null>(null);

  useEffect(() => {
    if (!open || !enabled) {
      if (pushedAt.current !== null) {
        const stillHere = window.location.href === pushedAt.current;
        pushedAt.current = null;
        if (stillHere) window.history.back();
      }
      return;
    }

    // Next's own state is kept, so its router still recognises the entry.
    window.history.pushState(window.history.state, '', window.location.href);
    pushedAt.current = window.location.href;

    const onPop = () => {
      if (pushedAt.current === null) return;
      pushedAt.current = null;
      closeRef.current();
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [open, enabled]);
}

/** True where the panels cover the page: below Tailwind's `lg` (1024px). */
export function coversPage(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(max-width: 1023.98px)').matches;
}
