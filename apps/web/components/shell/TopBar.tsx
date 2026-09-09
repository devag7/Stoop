'use client';

import { cn } from '@sprintwire/ui';
import { useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useState } from 'react';

/**
 * The bar above both navigation tiers.
 *
 * Search lives here, centred, rather than inside a sidebar. That is not a
 * cosmetic move: search crosses every surface in this product — items,
 * messages, documents — so putting it inside the tier that lists channels
 * implied it searched channels. Centred and full-width, it belongs to the
 * application instead of to one section of it.
 *
 * History controls sit on the left because this app is a place you navigate
 * within, not a document you scroll; people arrive at an item from a message
 * and want to get back.
 */
export function TopBar({
  onSearch,
  searchHint,
  right,
}: {
  onSearch?: () => void;
  /** What search covers here — it names the workspace so the scope is visible. */
  searchHint: string;
  right?: ReactNode;
}) {
  const router = useRouter();
  const [mac, setMac] = useState(false);

  useEffect(() => {
    setMac(/mac/i.test(navigator.platform));
  }, []);

  useEffect(() => {
    if (!onSearch) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        onSearch?.();
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onSearch]);

  return (
    <header className="flex h-[46px] shrink-0 items-center gap-3 bg-chrome px-3">
      <div className="flex w-[250px] shrink-0 items-center gap-0.5">
        <BarButton label="Back" onClick={() => router.back()}>
          <path d="M12 5.2 7.2 10l4.8 4.8" />
        </BarButton>
        <BarButton label="Forward" onClick={() => router.forward()}>
          <path d="m8 5.2 4.8 4.8L8 14.8" />
        </BarButton>
      </div>

      <div className="flex min-w-0 flex-1 justify-center">
        <button
          type="button"
          onClick={onSearch}
          disabled={!onSearch}
          className={cn(
            'flex h-[30px] w-full max-w-[540px] items-center gap-2.5 rounded-md px-2.5',
            'bg-chrome-hover text-left transition-colors duration-fast ease-out',
            onSearch ? 'hover:bg-chrome-active' : 'cursor-not-allowed opacity-60',
          )}
        >
          <svg
            aria-hidden="true"
            className="shrink-0 text-on-chrome-faint"
            fill="none"
            height="14"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth="1.6"
            viewBox="0 0 20 20"
            width="14"
          >
            <circle cx="8.9" cy="8.9" r="5.3" />
            <path d="m12.9 12.9 3.4 3.4" />
          </svg>
          <span className="min-w-0 flex-1 truncate text-[12.5px] text-on-chrome-muted">
            {searchHint}
          </span>
          <kbd className="hidden shrink-0 font-mono text-[10.5px] text-on-chrome-faint sm:block">
            {mac ? '⌘' : 'Ctrl '}K
          </kbd>
        </button>
      </div>

      <div className="flex w-[250px] shrink-0 items-center justify-end gap-1.5">{right}</div>
    </header>
  );
}

function BarButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className={cn(
        'flex h-7 w-7 items-center justify-center rounded-md text-on-chrome-faint',
        'transition-colors duration-fast ease-out hover:bg-chrome-hover hover:text-on-chrome-muted',
      )}
    >
      <svg
        aria-hidden="true"
        fill="none"
        height="16"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.6"
        viewBox="0 0 20 20"
        width="16"
      >
        {children}
      </svg>
    </button>
  );
}
