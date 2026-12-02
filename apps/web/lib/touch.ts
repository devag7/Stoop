'use client';

import { useEffect, useState } from 'react';

/**
 * Whether the main pointer is a finger (`pointer: coarse`).
 *
 * Read after mount, not during render: the server cannot know, and a first
 * render that disagreed with the server's HTML would be a hydration error.
 * The answer for the first frame is therefore "no", which is the desktop
 * behaviour every phone also tolerates for that one frame.
 */
export function useCoarsePointer(): boolean {
  const [coarse, setCoarse] = useState(false);
  useEffect(() => {
    const query = window.matchMedia('(pointer: coarse)');
    setCoarse(query.matches);
    const onChange = (event: MediaQueryListEvent) => setCoarse(event.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return coarse;
}
