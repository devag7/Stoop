'use client';

import { Mark } from '@/components/shell/Mark';
import { cn } from '@sprintwire/ui';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

export interface SwitchableWorkspace {
  id: string;
  name: string;
  slug: string;
}

/**
 * The workspace this session is looking at, and a way to leave it.
 *
 * A menu rather than a modal: switching workspace is navigation, and a dialog
 * for navigation is the "modal as first thought" reflex. It closes on Escape,
 * on outside click, and on selection.
 */
export function WorkspaceSwitcher({
  current,
  workspaces,
}: {
  current: { name: string; slug: string } | undefined;
  workspaces: SwitchableWorkspace[];
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    function onPointerDown(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const others = workspaces.filter((workspace) => workspace.slug !== current?.slug);

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-haspopup="menu"
        className={cn(
          'flex h-9 w-full items-center gap-2 rounded-md px-2 text-left',
          'transition-colors duration-fast ease-out hover:bg-hover',
          open && 'bg-hover',
        )}
      >
        <Mark size={18} />
        <span className="min-w-0 flex-1 truncate font-medium text-sm text-primary">
          {current?.name ?? 'SprintWire'}
        </span>
        <Chevron open={open} />
      </button>

      {open ? (
        <div
          role="menu"
          className={cn(
            'absolute top-full left-0 z-50 mt-1 w-full min-w-56 overflow-hidden rounded-lg',
            'border border-border-subtle bg-surface-raised shadow-lg',
          )}
        >
          {others.length > 0 ? (
            <div className="flex flex-col p-1">
              {others.map((workspace) => (
                <Link
                  key={workspace.id}
                  role="menuitem"
                  href={`/w/${workspace.slug}`}
                  onClick={() => setOpen(false)}
                  className="flex h-7 items-center rounded-md px-2 text-secondary text-sm transition-colors duration-fast ease-out hover:bg-hover hover:text-primary"
                >
                  <span className="truncate">{workspace.name}</span>
                </Link>
              ))}
            </div>
          ) : null}

          <div className={cn('p-1', others.length > 0 && 'border-t border-border-subtle')}>
            <Link
              role="menuitem"
              href="/w"
              onClick={() => setOpen(false)}
              className="flex h-7 items-center rounded-md px-2 text-secondary text-sm transition-colors duration-fast ease-out hover:bg-hover hover:text-primary"
            >
              All workspaces
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={cn(
        'shrink-0 text-tertiary transition-transform duration-fast ease-out',
        open && 'rotate-180',
      )}
    >
      <path d="M3 4.5 6 7.5 9 4.5" />
    </svg>
  );
}
