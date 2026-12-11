'use client';

import { Mark } from '@/components/shell/Mark';
import { usePopover } from '@/lib/use-popover';
import { CaretDown } from '@phosphor-icons/react';
import { cn } from '@stoop/ui';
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
  compact = false,
  canCreate = false,
  createHref,
}: {
  current: { name: string; slug: string } | undefined;
  workspaces: SwitchableWorkspace[];
  /**
   * Chevron only, for the sub-nav header — which already names the workspace
   * on the line above, so repeating it in the trigger would be the same word
   * twice, 4px apart.
   */
  compact?: boolean;
  /** Admins and owners can start another workspace alongside this one. */
  canCreate?: boolean;
  createHref?: string;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    function onPointerDown(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);
  // Focus in on opening, arrows between items, and Escape back to the trigger.
  const panel = useRef<HTMLDivElement>(null);
  usePopover({ open, panel, menu: true, onClose: () => setOpen(false) });

  const others = workspaces.filter((workspace) => workspace.slug !== current?.slug);

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={compact ? 'Switch workspace' : undefined}
        className={cn(
          'flex items-center rounded-md text-left transition-colors duration-fast ease-out',
          compact
            ? 'h-[26px] w-[26px] justify-center hover:bg-chrome-hover'
            : 'h-9 w-full gap-2 px-2 hover:bg-hover',
          open && (compact ? 'bg-chrome-hover' : 'bg-hover'),
        )}
      >
        {compact ? null : (
          <>
            <Mark size={18} />
            <span className="min-w-0 flex-1 truncate font-medium text-sm text-primary">
              {current?.name ?? 'Stoop'}
            </span>
          </>
        )}
        <Chevron compact={compact} open={open} />
      </button>

      {open ? (
        <div
          aria-label="Workspaces"
          ref={panel}
          role="menu"
          className={cn(
            'absolute top-full z-50 mt-1 min-w-56 overflow-hidden rounded-lg',
            // Compact, it sits at the right of the sidebar's header: opening
            // rightwards ran it about 70px off a phone's screen (Dec 3).
            compact ? 'right-0' : 'left-0 w-full',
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
            {canCreate && createHref ? (
              <Link
                role="menuitem"
                href={createHref}
                onClick={() => setOpen(false)}
                className="flex h-7 items-center rounded-md px-2 text-secondary text-sm transition-colors duration-fast ease-out hover:bg-hover hover:text-primary"
              >
                New workspace…
              </Link>
            ) : null}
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

function Chevron({ compact, open }: { compact: boolean; open: boolean }) {
  return (
    <CaretDown
      aria-hidden="true"
      className={cn(
        'shrink-0 transition-transform duration-fast ease-out',
        compact ? 'text-on-chrome-muted' : 'text-tertiary',
        open && 'rotate-180',
      )}
      size={14}
      weight="bold"
    />
  );
}
