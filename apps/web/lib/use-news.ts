'use client';

import { useEffect, useState } from 'react';

/** How long after a page starts everything on it counts as "already there". */
const SETTLE_MS = 1500;

/**
 * Whether this element appeared after the page settled: news, worth a small
 * movement. A badge already on the sidebar when the app opens is not news,
 * and twenty of them popping at once would be noise; one that appears while
 * you are working is.
 *
 * Decided after mount, so the server's HTML and the first client render are
 * the same (no hydration mismatch), and the class lands a frame later — the
 * animation still plays, since it starts when the class is added.
 */
export function useIsNews(): boolean {
  const [news, setNews] = useState(false);
  useEffect(() => {
    if (performance.now() > SETTLE_MS) setNews(true);
  }, []);
  return news;
}
