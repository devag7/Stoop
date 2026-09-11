'use client';

import { cn } from '@sprintwire/ui';
import Link from 'next/link';
import { type ReactNode, useEffect, useState } from 'react';

/**
 * The channel sidebar, as in Slack's Aubergine theme.
 *
 * Rows are 15px on the chrome colour. The row you are on is filled blue; a row
 * with something unread is bold white; everything else is the muted lilac and
 * lightens on hover. Counts are red pills, because they are mentions and
 * direct messages — things addressed to you — and red is what says so.
 */
export function NavItem({
  href,
  icon,
  label,
  trailing,
  active = false,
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
        'group/nav flex h-7 items-center gap-2 rounded-md px-3 text-[15px]',
        'transition-colors duration-fast ease-out',
        active
          ? 'bg-chrome-selected text-on-chrome'
          : unread
            ? 'font-bold text-on-chrome hover:bg-chrome-hover'
            : 'text-on-chrome-muted hover:bg-chrome-hover hover:text-on-chrome',
      )}
    >
      {icon ? (
        <span
          className={cn(
            'flex h-5 w-5 shrink-0 items-center justify-center',
            active ? 'text-on-chrome' : 'opacity-80',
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

export function NavCount({ value, active = false }: { value: number; active?: boolean }) {
  if (value <= 0) return null;
  return (
    <span
      className={cn(
        'flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full px-1',
        'font-bold text-[11px] leading-none',
        active ? 'bg-white/25 text-on-chrome' : 'bg-badge text-white',
      )}
    >
      {value > 99 ? '99+' : value}
    </span>
  );
}

export function NavMeta({ children }: { children: ReactNode }) {
  return <span className="shrink-0 font-mono text-[10.5px] text-on-chrome-faint">{children}</span>;
}

/**
 * A section heading, and — when it is given its rows — a collapsible section.
 *
 * Open or closed is remembered per section in this browser, the way Slack keeps
 * a collapsed "Channels" collapsed.
 */
export function NavSection({
  label,
  action,
  children,
  storageKey,
}: {
  label: string;
  action?: ReactNode;
  children?: ReactNode;
  storageKey?: string;
}) {
  const [open, setOpen] = useState(true);
  const key = storageKey ? `sprintwire.nav.${storageKey}` : null;

  useEffect(() => {
    if (!key) return;
    try {
      if (localStorage.getItem(key) === 'closed') setOpen(false);
    } catch {
      // No storage: every section starts open, which is the safe default.
    }
  }, [key]);

  function toggle() {
    setOpen((current) => {
      const next = !current;
      if (key) {
        try {
          localStorage.setItem(key, next ? 'open' : 'closed');
        } catch {
          // The choice lasts for this page only.
        }
      }
      return next;
    });
  }

  const heading = (
    <div className="mt-2 flex h-7 items-center gap-1 px-2">
      {children ? (
        <button
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-0.5 text-left font-bold text-[13px] text-on-chrome-faint transition-colors duration-fast ease-out hover:text-on-chrome"
          onClick={toggle}
          type="button"
        >
          <svg
            aria-hidden="true"
            className={cn('h-2.5 w-2.5 shrink-0 transition-transform', open && 'rotate-90')}
            fill="none"
            viewBox="0 0 16 16"
          >
            <path
              d="M6 12l4-4-4-4"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="1.8"
            />
          </svg>
          <span className="truncate">{label}</span>
        </button>
      ) : (
        <span className="px-1 font-bold text-[13px] text-on-chrome-faint">{label}</span>
      )}
      {action ? <span className="ml-auto flex items-center">{action}</span> : null}
    </div>
  );

  if (!children) return heading;
  return (
    <div>
      {heading}
      {open ? children : null}
    </div>
  );
}

export function NavGroup({ children }: { children: ReactNode }) {
  return <nav className="flex flex-col gap-px">{children}</nav>;
}

export function NavDivider() {
  return <div aria-hidden="true" className="mx-3 my-1.5 h-px bg-border-on-chrome" />;
}

export function SubNav({
  label,
  header,
  children,
}: {
  label: string;
  header: ReactNode;
  children: ReactNode;
}) {
  return (
    // An `aside`, not a `div`: this is navigation complementary to the page,
    // and the role is how a screen reader user skips past it in one gesture.
    <aside
      aria-label={label}
      className="hidden w-[260px] shrink-0 flex-col border-border-on-chrome border-r bg-chrome md:flex"
    >
      <div className="flex h-[50px] shrink-0 items-center gap-1.5 border-border-on-chrome border-b pr-2 pl-4">
        {header}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">{children}</div>
    </aside>
  );
}

export function SubNavHeader({
  title,
  section,
  action,
}: {
  title: string;
  section?: string;
  action?: ReactNode;
}) {
  return (
    <>
      <div className="min-w-0 flex-1">
        <div className="truncate font-black text-[17px] text-on-chrome leading-tight">{title}</div>
        {section ? (
          <div className="truncate text-[11px] text-on-chrome-muted">{section}</div>
        ) : null}
      </div>
      {action}
    </>
  );
}
