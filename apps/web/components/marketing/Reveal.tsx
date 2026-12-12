'use client';

import { cn } from '@stoop/ui';
import { type ReactNode, useEffect, useRef, useState } from 'react';

/**
 * A landing-page section that fades up once as it scrolls into view.
 *
 * Visible in the server's HTML, so crawlers, readers without JavaScript and
 * anyone whose browser never runs this see every word. After hydration only a
 * section still below the fold is lowered and faded; it rises into place the
 * first time it enters the viewport and then stays put — scrolling back up
 * never replays it. Reduced motion skips it entirely.
 *
 * Marketing pages only: inside the product nothing animates on scroll.
 */
export function Reveal({ children, className }: { children: ReactNode; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'shown' | 'waiting' | 'revealed'>('shown');

  useEffect(() => {
    const element = box.current;
    if (!element || typeof IntersectionObserver === 'undefined') return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (element.getBoundingClientRect().top < window.innerHeight) return;
    setState('waiting');
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setState('revealed');
          observer.disconnect();
        }
      },
      { rootMargin: '0px 0px -10% 0px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      className={cn(
        state === 'waiting' && 'translate-y-4 opacity-0',
        state === 'revealed' && 'transition-[opacity,transform] duration-slow ease-out',
        className,
      )}
      ref={box}
    >
      {children}
    </div>
  );
}
