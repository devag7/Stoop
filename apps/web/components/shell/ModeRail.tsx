'use client';

import { cn } from '@sprintwire/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';

/**
 * The five things this product is, as a column of destinations.
 *
 * The rail is the outer of two navigation tiers. It answers "which part of the
 * app" and never changes; the tier beside it answers "which thing inside that
 * part" and is replaced wholesale on every switch. One tier trying to do both
 * jobs is what made the old sidebar a flat list of eleven unrelated rows — a
 * channel and a project sat at the same level, so neither read as a place.
 *
 * Icon over label, not icon alone: a bare icon rail is a memory test, and this
 * one has two glyphs (chat, agents) that no icon distinguishes reliably.
 */
export type { ModeKey } from '@/lib/navigation';
import type { ModeKey } from '@/lib/navigation';

export interface Mode {
  key: ModeKey;
  label: string;
  href: string;
  icon: ReactNode;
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
        'relative flex w-12 flex-col items-center gap-1 rounded-lg py-1.5',
        'transition-colors duration-fast ease-out',
        active
          ? 'bg-chrome-active text-on-chrome'
          : 'text-on-chrome-muted hover:bg-chrome-hover hover:text-on-chrome',
      )}
    >
      <span className="flex h-9 w-9 items-center justify-center rounded-lg">{mode.icon}</span>
      <span className="font-bold text-[11px] leading-none">{mode.label}</span>
      {mode.badge ? (
        <span
          aria-label={`${mode.badge} unread`}
          className={cn(
            'absolute top-0 right-1 flex h-[18px] min-w-[18px] items-center justify-center',
            'rounded-full border-2 border-rail bg-badge px-1',
            'font-bold text-[10px] text-white leading-none',
          )}
        >
          {mode.badge > 99 ? '99+' : mode.badge}
        </span>
      ) : null}
    </Link>
  );
}

/* ── The glyph set ────────────────────────────────────────────────────────────
 * One family: 20px grid, stroke only, 1.5 weight, round joins. Drawn here
 * rather than imported so the rail has no icon-package dependency and every
 * shape is tuned to this size — at 21px an off-the-shelf 24px icon reads thin.
 */

function glyph(children: ReactNode) {
  return (
    <svg
      aria-hidden="true"
      fill="none"
      height="21"
      viewBox="0 0 20 20"
      width="21"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

export const HomeGlyph = () =>
  glyph(
    <path d="M3.6 8.3 10 3.2l6.4 5.1v7.4a1.1 1.1 0 0 1-1.1 1.1h-3.2v-4.6H7.9v4.6H4.7a1.1 1.1 0 0 1-1.1-1.1V8.3Z" />,
  );

export const ChatGlyph = () =>
  glyph(
    <path d="M16.8 11.4a1.9 1.9 0 0 1-1.9 1.9H7.4L4 16.3V5.4a1.9 1.9 0 0 1 1.9-1.9h9a1.9 1.9 0 0 1 1.9 1.9v6Z" />,
  );

export const WorkGlyph = () =>
  glyph(
    <>
      <rect height="12" rx="1.2" width="4" x="3.2" y="4.2" />
      <rect height="8" rx="1.2" width="4" x="8.2" y="4.2" />
      <rect height="10" rx="1.2" width="3.6" x="13.2" y="4.2" />
    </>,
  );

export const InboxGlyph = () =>
  glyph(
    <path d="M3.2 7.4h13.6M3.2 7.4v7.2a1.2 1.2 0 0 0 1.2 1.2h11.2a1.2 1.2 0 0 0 1.2-1.2V7.4M6.6 7.4V5.2a1.2 1.2 0 0 1 1.2-1.2h4.4a1.2 1.2 0 0 1 1.2 1.2v2.2" />,
  );

export const AgentsGlyph = () =>
  glyph(<path d="M10 3.2 11.6 7.5 15.9 9.1 11.6 10.7 10 15 8.4 10.7 4.1 9.1 8.4 7.5 10 3.2Z" />);

export const DmsGlyph = () =>
  glyph(
    <>
      <path d="M3.4 5.4a1.6 1.6 0 0 1 1.6-1.6h6.4a1.6 1.6 0 0 1 1.6 1.6v3.6a1.6 1.6 0 0 1-1.6 1.6H8l-2.6 2.2v-2.2H5a1.6 1.6 0 0 1-1.6-1.6V5.4Z" />
      <path d="M13 7.4h2a1.6 1.6 0 0 1 1.6 1.6v3.6a1.6 1.6 0 0 1-1.6 1.6h-.4v2.2L12 14.2H9.6a1.6 1.6 0 0 1-1.5-1" />
    </>,
  );

export const ActivityGlyph = () =>
  glyph(
    <path d="M10 3.4a4.4 4.4 0 0 0-4.4 4.4v2.6l-1.3 2.1h11.4l-1.3-2.1V7.8A4.4 4.4 0 0 0 10 3.4ZM8.2 14.8a1.9 1.9 0 0 0 3.6 0" />,
  );
