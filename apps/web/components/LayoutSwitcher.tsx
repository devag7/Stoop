'use client';

import { cn } from '@sprintwire/ui';
import { useEffect, useState } from 'react';

export type LayoutKind = 'board' | 'list' | 'table' | 'calendar' | 'timeline';

export const LAYOUT_STORAGE_KEY = 'sprintwire.layout';

export const LAYOUTS: { value: LayoutKind; label: string }[] = [
  { value: 'board', label: 'Board' },
  { value: 'list', label: 'List' },
  { value: 'table', label: 'Table' },
  { value: 'calendar', label: 'Calendar' },
  { value: 'timeline', label: 'Timeline' },
];

/** The set the stored value is checked against, so a stale one cannot get in. */
const LAYOUT_VALUES = new Set<string>(LAYOUTS.map((layout) => layout.value));

/**
 * Remembers the chosen layout across visits.
 *
 * The hook always starts at `board` so the server-rendered markup and the first
 * client render agree; the stored value is applied in an effect. Reading
 * `localStorage` during render would be a hydration mismatch even when it does
 * not throw — and it does throw, in private windows and locked-down profiles.
 */
export function useStoredLayout(): [LayoutKind, (next: LayoutKind) => void] {
  const [layout, setLayout] = useState<LayoutKind>('board');

  useEffect(() => {
    try {
      const stored = localStorage.getItem(LAYOUT_STORAGE_KEY);
      // Checked against the list rather than an inline union: the two drifted
      // the moment a layout was added, and a stored value that is no longer a
      // layout would render nothing at all.
      if (stored && LAYOUT_VALUES.has(stored)) setLayout(stored as LayoutKind);
    } catch {
      // No stored preference is reachable. `board` is the right default.
    }
  }, []);

  function choose(next: LayoutKind) {
    setLayout(next);
    try {
      localStorage.setItem(LAYOUT_STORAGE_KEY, next);
    } catch {
      // The switch still works; it just will not survive a reload.
    }
  }

  return [layout, choose];
}

export interface LayoutSwitcherProps {
  value: LayoutKind;
  onChange: (next: LayoutKind) => void;
  className?: string;
}

export function LayoutSwitcher({ value, onChange, className }: LayoutSwitcherProps) {
  return (
    // A real <fieldset> rather than a div with role="group": screen readers
    // announce the legend when focus enters the group, so the buttons are heard
    // as "Layout — Board" instead of a bare "Board".
    <fieldset
      className={cn(
        'inline-flex items-center gap-0.5 rounded-lg border border-border-subtle bg-surface p-0.5',
        className,
      )}
    >
      <legend className="sr-only">Layout</legend>
      {LAYOUTS.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={cn(
              'flex h-7 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium transition-colors duration-150 ease-out',
              active
                ? 'bg-selected text-accent-subtle-text'
                : 'text-secondary hover:bg-hover hover:text-primary',
            )}
          >
            <LayoutIcon kind={option.value} />
            {option.label}
          </button>
        );
      })}
    </fieldset>
  );
}

function LayoutIcon({ kind }: { kind: LayoutKind }) {
  if (kind === 'board') {
    return (
      <svg width="13" height="13" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
        <rect x="1" y="2" width="3.4" height="10" rx="1" />
        <rect x="5.3" y="2" width="3.4" height="7" rx="1" />
        <rect x="9.6" y="2" width="3.4" height="9" rx="1" />
      </svg>
    );
  }

  if (kind === 'list') {
    return (
      <svg width="13" height="13" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
        <rect x="1" y="2.2" width="12" height="1.7" rx="0.85" />
        <rect x="1" y="6.15" width="12" height="1.7" rx="0.85" />
        <rect x="1" y="10.1" width="12" height="1.7" rx="0.85" />
      </svg>
    );
  }

  return (
    <svg width="13" height="13" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
      <rect x="1" y="2" width="12" height="2.2" rx="0.8" />
      <rect x="1" y="5.4" width="5.2" height="6.6" rx="0.8" />
      <rect x="7.8" y="5.4" width="5.2" height="6.6" rx="0.8" />
    </svg>
  );
}
