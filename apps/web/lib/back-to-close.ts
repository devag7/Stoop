'use client';

import { useRouter } from 'next/navigation';
import { type MouseEvent, useCallback, useEffect, useRef } from 'react';

/**
 * The phone's Back button closes an open panel instead of leaving the page.
 *
 * On Android, Back with the thread or the navigation drawer open used to
 * leave the channel altogether (found Dec 3). Opening now adds one history
 * entry at the same address, and Back pops it, which closes the panel.
 *
 * Closing it any other way (its X, the scrim, Escape) takes that entry back
 * off, but only while the address is still the one it was pushed at.
 *
 * A link inside the panel is the hard case. Next changes the address only
 * once the new page is ready, so the panel closing on the click still saw
 * the old address, went back, and that cancelled the navigation: on a phone,
 * picking another channel in the drawer closed the drawer and stayed put
 * (found live, Dec 3). So the panel hands its links to `onLinkClick`
 * (capture phase): the entry comes off first, and the navigation starts
 * once it has, leaving history as it would be without the panel.
 *
 * `enabled` limits it to the layouts where the panel covers the page.
 */
export function useBackToClose(
  open: boolean,
  close: () => void,
  enabled = true,
): (event: MouseEvent) => void {
  const router = useRouter();
  const closeRef = useRef(close);
  closeRef.current = close;
  // The address the entry was pushed at, while one is on the stack.
  const pushedAt = useRef<string | null>(null);
  // Where to go once the entry is off, for a link followed from the panel.
  const thenGo = useRef<string | null>(null);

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
      const href = thenGo.current;
      thenGo.current = null;
      if (href) router.push(href);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [open, enabled, router]);

  return useCallback((event: MouseEvent) => {
    if (pushedAt.current === null) return;
    const href = internalHref(event);
    if (href === null) return;
    // Neither the browser nor Next's Link follows it; the entry comes off
    // first and `onPop` goes on from there.
    event.preventDefault();
    event.stopPropagation();
    const here = window.location.pathname + window.location.search + window.location.hash;
    thenGo.current = href === here ? null : href;
    window.history.back();
  }, []);
}

/** The in-app address a plain click on a link goes to, or null. */
function internalHref(event: MouseEvent): string | null {
  if (event.defaultPrevented || event.button !== 0) return null;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const link = (event.target as Element | null)?.closest?.('a[href]');
  if (!(link instanceof HTMLAnchorElement)) return null;
  if (link.target && link.target !== '_self') return null;
  if (link.hasAttribute('download')) return null;
  const url = new URL(link.href, window.location.href);
  if (url.origin !== window.location.origin) return null;
  return url.pathname + url.search + url.hash;
}

/** True where the panels cover the page: below Tailwind's `lg` (1024px). */
export function coversPage(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(max-width: 1023.98px)').matches;
}
