'use client';

import { cn } from '@sprintwire/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';

/**
 * One row of navigation.
 *
 * 28px tall rather than the comfortable 36–40px a marketing sidebar would use.
 * This list is read in bulk and scanned dozens of times an hour, and the type
 * scale bottoms out at 11px precisely so rows like this can tighten.
 *
 * Selection is one of the three places the copper accent is allowed to appear,
 * and it is carried by `bg-selected` plus a weight change rather than by colour
 * alone — the same rule the status colours follow.
 */
export function NavItem({
  href,
  icon,
  label,
  trailing,
  active = false,
}: {
  href: string;
  icon?: ReactNode;
  label: string;
  trailing?: ReactNode;
  active?: boolean;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'group/nav flex h-7 items-center gap-2 rounded-md px-2 text-sm',
        'transition-colors duration-fast ease-out',
        active
          ? 'bg-selected font-medium text-primary'
          : 'text-secondary hover:bg-hover hover:text-primary',
      )}
    >
      {icon ? (
        <span
          className={cn(
            'flex h-4 w-4 shrink-0 items-center justify-center transition-colors duration-fast ease-out',
            active ? 'text-accent' : 'text-tertiary group-hover/nav:text-secondary',
          )}
        >
          {icon}
        </span>
      ) : null}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {trailing}
    </Link>
  );
}

/**
 * A section label. Mono uppercase at 11px, which is the micro-label role the
 * type scale reserves the mono face for — it reads as structure rather than as
 * something clickable, so it never competes with the rows beneath it.
 */
export function NavSection({ label, action }: { label: string; action?: ReactNode }) {
  return (
    <div className="flex h-6 items-center gap-2 px-2">
      <span className="font-mono text-2xs uppercase tracking-caps text-tertiary">{label}</span>
      {action ? <span className="ml-auto flex items-center">{action}</span> : null}
    </div>
  );
}

export function NavGroup({ children }: { children: ReactNode }) {
  return <nav className="flex flex-col gap-px">{children}</nav>;
}
