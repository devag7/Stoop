'use client';

import { cn } from '@sprintwire/ui';
import { useEffect, useState } from 'react';

/**
 * The search affordance.
 *
 * Shaped like a field but is a button, because it opens a palette rather than
 * accepting text in place — a real input here would promise inline results the
 * shell cannot yet deliver. The palette itself lands with cross-surface search;
 * until then this is honest about being unfinished by saying so on activation
 * rather than by looking disabled, which would teach people to ignore it.
 */
export function SearchTrigger({ onOpen }: { onOpen?: () => void }) {
  const [mac, setMac] = useState(false);

  useEffect(() => {
    setMac(/mac/i.test(navigator.platform));
  }, []);

  useEffect(() => {
    if (!onOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        onOpen?.();
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onOpen]);

  return (
    <button
      type="button"
      onClick={onOpen}
      disabled={!onOpen}
      className={cn(
        'flex h-7 w-full items-center gap-2 rounded-md border border-border-subtle bg-surface px-2',
        'text-left text-sm text-tertiary transition-colors duration-fast ease-out',
        onOpen
          ? 'hover:border-border-default hover:text-secondary'
          : 'cursor-not-allowed opacity-60',
      )}
    >
      <SearchIcon />
      <span className="min-w-0 flex-1 truncate">Search</span>
      <kbd className="hidden shrink-0 font-mono text-2xs text-tertiary sm:block">
        {mac ? '⌘' : 'Ctrl '}K
      </kbd>
    </button>
  );
}

function SearchIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <circle cx="6.25" cy="6.25" r="4.25" />
      <path d="m9.5 9.5 2.5 2.5" />
    </svg>
  );
}
