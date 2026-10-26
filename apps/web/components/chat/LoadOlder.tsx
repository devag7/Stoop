'use client';

import { useEffect, useRef } from 'react';

/**
 * The top of the timeline, when there is more above it.
 *
 * It loads on its own as it scrolls into view — reading history should be a
 * scroll, not a chore — and it is also a real button, because an observer alone
 * is invisible to a keyboard and to anybody whose browser never fires it.
 */
export function LoadOlder({
  loading,
  onLoad,
}: {
  loading: boolean;
  onLoad: () => void;
}) {
  const node = useRef<HTMLButtonElement>(null);
  const latest = useRef(onLoad);
  latest.current = onLoad;

  useEffect(() => {
    const element = node.current;
    if (!element || loading || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) latest.current();
      },
      { rootMargin: '200px 0px 0px 0px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [loading]);

  return (
    <button
      className="mx-auto my-2 rounded-full border border-border-subtle px-3 py-1 text-secondary text-xs transition-colors duration-fast ease-out hover:bg-hover hover:text-primary disabled:opacity-60"
      disabled={loading}
      onClick={onLoad}
      ref={node}
      type="button"
    >
      {loading ? 'Loading earlier messages…' : 'Load earlier messages'}
    </button>
  );
}
