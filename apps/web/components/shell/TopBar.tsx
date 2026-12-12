'use client';

import { ArrowLeft, ArrowRight, List, MagnifyingGlass, X } from '@phosphor-icons/react';
import { cn } from '@stoop/ui';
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
  onMenu,
  menuOpen = false,
  searchHint,
  right,
}: {
  onSearch?: () => void;
  /** Opens the navigation drawer. Only shown below the `md` breakpoint. */
  onMenu?: () => void;
  menuOpen?: boolean;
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
    <header className="flex h-[calc(2.75rem+env(safe-area-inset-top))] shrink-0 select-none items-center gap-2 bg-topbar px-3 pt-[env(safe-area-inset-top)]">
      <div className="flex shrink-0 items-center gap-1 md:w-[160px]">
        {onMenu ? (
          <BarButton
            className="md:hidden"
            label={menuOpen ? 'Close navigation' : 'Open navigation'}
            expanded={Boolean(menuOpen)}
            onClick={onMenu}
          >
            {menuOpen ? <X size={18} /> : <List size={18} />}
          </BarButton>
        ) : null}
        <BarButton className="hidden md:flex" label="Back" onClick={() => router.back()}>
          <ArrowLeft size={16} />
        </BarButton>
        <BarButton className="hidden md:flex" label="Forward" onClick={() => router.forward()}>
          <ArrowRight size={16} />
        </BarButton>
      </div>

      <div className="flex min-w-0 flex-1 justify-center">
        <button
          type="button"
          onClick={onSearch}
          disabled={!onSearch}
          className={cn(
            'flex h-7 w-full max-w-[720px] items-center gap-2 rounded-lg px-3',
            'border border-border-on-chrome bg-chrome-active text-left transition-colors duration-fast ease-out',
            onSearch ? 'hover:bg-chrome-hover' : 'cursor-not-allowed opacity-60',
          )}
        >
          <MagnifyingGlass aria-hidden="true" className="shrink-0 text-on-chrome-muted" size={15} />
          <span className="min-w-0 flex-1 truncate text-[13px] text-on-chrome/80">
            {searchHint}
          </span>
          <kbd className="hidden shrink-0 font-mono text-[10.5px] text-on-chrome-faint sm:block">
            {mac ? '⌘' : 'Ctrl '}K
          </kbd>
        </button>
      </div>

      <div className="hidden w-[160px] shrink-0 items-center justify-end gap-1.5 md:flex">
        {right}
      </div>
    </header>
  );
}

function BarButton({
  label,
  onClick,
  className,
  expanded,
  children,
}: {
  label: string;
  onClick: () => void;
  className?: string;
  /** For a button that opens a panel: whether it is open. */
  expanded?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      {...(expanded === undefined ? {} : { 'aria-expanded': expanded })}
      onClick={onClick}
      className={cn(
        'flex size-7 items-center justify-center rounded-md text-on-chrome-muted pointer-coarse:size-10',
        'transition-colors duration-fast ease-out hover:bg-chrome-hover hover:text-on-chrome',
        className,
      )}
    >
      <span aria-hidden="true" className="flex">
        {children}
      </span>
    </button>
  );
}
