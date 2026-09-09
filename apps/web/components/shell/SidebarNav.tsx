'use client';

import { cn } from '@sprintwire/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';

/**
 * One row of the sub-navigation tier.
 *
 * 28px tall rather than the comfortable 36–40px a marketing sidebar would use.
 * This list is read in bulk and scanned dozens of times an hour, and the type
 * scale bottoms out at 11px precisely so rows like this can tighten.
 *
 * These rows sit on the chrome surface, so their colours come from the
 * `on-chrome` foregrounds — `text-secondary` here would be a 2:1 grey on near
 * black. Selection is carried by the copper fill plus a weight change rather
 * than by colour alone, the same rule the status colours follow.
 */
export function NavItem({
  href,
  icon,
  label,
  trailing,
  active = false,
  /** Something is waiting in here. Bolds the label; pair with `trailing`. */
  unread = false,
}: {
  href: string;
  icon?: ReactNode;
  label: string;
  trailing?: ReactNode;
  active?: boolean;
  unread?: boolean;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'group/nav flex h-7 items-center gap-2 rounded-md px-2 text-[13px]',
        'transition-colors duration-fast ease-out',
        active
          ? 'bg-accent font-semibold text-on-accent'
          : unread
            ? 'font-semibold text-on-chrome hover:bg-chrome-hover'
            : 'text-on-chrome-muted hover:bg-chrome-hover hover:text-on-chrome',
      )}
    >
      {icon ? (
        <span
          className={cn(
            'flex h-4 w-4 shrink-0 items-center justify-center',
            active ? 'text-on-accent/85' : 'text-on-chrome-faint',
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
 * A count on a nav row. Reads as a quantity rather than as an alert — the
 * copper badge on the mode rail is the only thing that gets to shout.
 */
export function NavCount({ value, active = false }: { value: number; active?: boolean }) {
  if (value <= 0) return null;
  return (
    <span
      className={cn(
        'flex h-[17px] min-w-[18px] shrink-0 items-center justify-center rounded-full px-1.5',
        'font-semibold text-[10.5px] leading-none',
        active ? 'bg-on-accent/20 text-on-accent' : 'bg-chrome-active text-on-chrome',
      )}
    >
      {value > 99 ? '99+' : value}
    </span>
  );
}

/** A plain trailing number, for a total that is not news. */
export function NavMeta({ children }: { children: ReactNode }) {
  return <span className="shrink-0 font-mono text-[10.5px] text-on-chrome-faint">{children}</span>;
}

/**
 * A section label. Uppercase at 10.5px with a wide track, which is the micro
 * label role — it reads as structure rather than as something clickable, so it
 * never competes with the rows beneath it.
 */
export function NavSection({ label, action }: { label: string; action?: ReactNode }) {
  return (
    <div className="mt-1.5 flex h-7 items-center gap-1.5 px-2">
      <span className="font-semibold text-[10.5px] uppercase tracking-caps text-on-chrome-faint">
        {label}
      </span>
      {action ? <span className="ml-auto flex items-center">{action}</span> : null}
    </div>
  );
}

export function NavGroup({ children }: { children: ReactNode }) {
  return <nav className="flex flex-col gap-px">{children}</nav>;
}

/**
 * The sub-navigation tier itself: a fixed 256px column on the chrome surface,
 * headed by whatever identifies the section it is listing.
 */
export function SubNav({
  label,
  header,
  children,
}: {
  /** Names the tier for assistive technology — it changes with the section. */
  label: string;
  header: ReactNode;
  children: ReactNode;
}) {
  return (
    // An `aside`, not a `div`: this is navigation complementary to the page,
    // and the role is how a screen reader user skips past it in one gesture.
    <aside aria-label={label} className="hidden w-64 shrink-0 flex-col bg-chrome pb-2 md:flex">
      <div className="flex h-11 shrink-0 items-center gap-1.5 pr-2 pl-3.5">{header}</div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2">{children}</div>
    </aside>
  );
}

/**
 * The section's name, plus what it is a section of. Two lines, because the
 * workspace name alone was ambiguous once there were five sections: the header
 * has to say both which workspace and which part of it.
 */
export function SubNavHeader({
  title,
  section,
  action,
}: {
  title: string;
  section: string;
  action?: ReactNode;
}) {
  return (
    <>
      <div className="min-w-0 flex-1">
        <div className="truncate font-display font-bold text-[14.5px] text-on-chrome tracking-tight">
          {title}
        </div>
        <div className="truncate text-[11px] text-on-chrome-faint">{section}</div>
      </div>
      {action}
    </>
  );
}
