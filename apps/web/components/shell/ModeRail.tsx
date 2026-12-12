'use client';

import { useIsNews } from '@/lib/use-news';
import type { Icon } from '@phosphor-icons/react';
import { cn } from '@stoop/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';

/**
 * The five things this product is, as a column of destinations.
 *
 * The rail is the outer of two navigation tiers. It answers "which part of the
 * app" and never changes; the tier beside it answers "which thing inside that
 * part" and is replaced wholesale on every switch. One tier trying to do both
 * jobs is what made the old sidebar a flat list of eleven unrelated rows — a
 * channel and a settings page sat at the same level, so neither read as a
 * place.
 *
 * Icon over label, not icon alone: a bare icon rail is a memory test, and this
 * one has two glyphs (chat, agents) that no icon distinguishes reliably. The
 * icon fills when its section is the one you are in, the way the selected tab
 * of a native app does, so "where am I" never rests on the background alone.
 */
export type { ModeKey } from '@/lib/navigation';
import type { ModeKey } from '@/lib/navigation';

export interface Mode {
  key: ModeKey;
  label: string;
  href: string;
  icon: Icon;
  /** Rendered over the icon's top-right. Absent when there is nothing waiting. */
  badge?: number;
}

export function ModeRail({
  modes,
  active,
  header,
  footer,
}: {
  modes: Mode[];
  active: ModeKey;
  /** The workspace mark at the top of the rail. */
  header?: ReactNode;
  /** The theme switch and the person's own avatar, at the bottom. */
  footer?: ReactNode;
}) {
  return (
    <nav
      aria-label="Sections"
      className="flex w-[68px] shrink-0 flex-col items-center gap-1 bg-rail py-3"
    >
      {header ? <div className="mb-3 flex justify-center">{header}</div> : null}
      {modes.map((mode) => (
        <ModeButton key={mode.key} mode={mode} active={mode.key === active} />
      ))}
      <div className="flex-1" />
      {footer ? <div className="flex flex-col items-center gap-2">{footer}</div> : null}
    </nav>
  );
}

function ModeButton({ mode, active }: { mode: Mode; active: boolean }) {
  return (
    <Link
      href={mode.href}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'group/mode relative flex w-[52px] flex-col items-center gap-1 rounded-lg py-1.5',
        'transition-colors duration-fast ease-out',
        active ? 'text-on-chrome' : 'text-on-chrome-muted hover:text-on-chrome',
      )}
    >
      <span
        className={cn(
          'flex size-9 items-center justify-center rounded-lg transition-colors duration-fast ease-out',
          active ? 'bg-chrome-active' : 'group-hover/mode:bg-chrome-hover',
        )}
      >
        <mode.icon aria-hidden="true" size={22} weight={active ? 'fill' : 'regular'} />
      </span>
      <span className="font-semibold text-[11px] leading-none">{mode.label}</span>
      {mode.badge ? <RailBadge count={mode.badge} /> : null}
    </Link>
  );
}

/** Pops in once when it appears while you work; never pulses. */
function RailBadge({ count }: { count: number }) {
  const news = useIsNews();
  return (
    <span
      className={cn(
        'absolute top-0 right-1 flex h-[18px] min-w-[18px] items-center justify-center',
        'rounded-full border-2 border-rail bg-badge px-1',
        'font-bold text-[10px] text-white leading-none',
        news && 'animate-pop-in',
      )}
    >
      {/* Read as "3 unread" after the section's name, not a bare "3". */}
      <span aria-hidden="true">{count > 99 ? '99+' : count}</span>
      <span className="sr-only">, {count} unread</span>
    </span>
  );
}
