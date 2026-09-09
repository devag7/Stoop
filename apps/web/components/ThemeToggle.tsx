'use client';

import { cn } from '@sprintwire/ui';
import { useEffect, useState } from 'react';

/**
 * The viewer has three states, not two — see packages/ui/README.md. "System"
 * is a real choice and the default, so it gets its own control rather than
 * being the thing you land on by clearing a checkbox.
 */
export type ThemeChoice = 'system' | 'light' | 'dark';

export const THEME_STORAGE_KEY = 'sprintwire.theme';

/**
 * Runs before first paint, inlined into <head>. Without it the document
 * renders in the OS theme and then snaps to the stored one — a flash that is
 * far more jarring in dark mode than in light.
 *
 * `localStorage` throws outright in some privacy configurations, so the whole
 * body is guarded. A theme is a preference; failing to read one must never
 * take the page down with it.
 */
export const THEME_BOOTSTRAP_SCRIPT = `(function(){try{var t=localStorage.getItem(${JSON.stringify(
  THEME_STORAGE_KEY,
)});if(t==='light'||t==='dark'){document.documentElement.setAttribute('data-theme',t);}}catch(e){}})();`;

function readStoredTheme(): ThemeChoice {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === 'light' || stored === 'dark') return stored;
  } catch {
    // Private browsing, disabled site data, a locked-down enterprise profile.
    // Fall through to the OS setting, which is the correct default anyway.
  }
  return 'system';
}

function applyTheme(choice: ThemeChoice) {
  const root = document.documentElement;
  if (choice === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', choice);

  try {
    if (choice === 'system') localStorage.removeItem(THEME_STORAGE_KEY);
    else localStorage.setItem(THEME_STORAGE_KEY, choice);
  } catch {
    // The attribute is already stamped; the choice simply will not survive a
    // reload. Better than refusing to switch at all.
  }
}

const OPTIONS: { value: ThemeChoice; label: string }[] = [
  { value: 'system', label: 'Match system theme' },
  { value: 'light', label: 'Light theme' },
  { value: 'dark', label: 'Dark theme' },
];

export function ThemeToggle({ onChrome = false }: { onChrome?: boolean }) {
  // Server and first client render must agree, so start at the default and
  // correct in an effect. Anything else is a hydration mismatch.
  const [choice, setChoice] = useState<ThemeChoice>('system');

  useEffect(() => {
    setChoice(readStoredTheme());
  }, []);

  function select(next: ThemeChoice) {
    setChoice(next);
    applyTheme(next);
  }

  return (
    <fieldset
      className={cn(
        'flex items-center gap-0.5 rounded-lg p-0.5',
        onChrome ? 'bg-chrome-hover' : 'border border-border-subtle bg-surface',
      )}
    >
      <legend className="sr-only">Theme</legend>
      {OPTIONS.map((option) => {
        const active = choice === option.value;
        return (
          <button
            key={option.value}
            type="button"
            aria-label={option.label}
            aria-pressed={active}
            onClick={() => select(option.value)}
            className={cn(
              'flex h-7 w-7 items-center justify-center rounded-md transition-colors duration-150 ease-out',
              onChrome
                ? active
                  ? 'bg-chrome-active text-on-chrome'
                  : 'text-on-chrome-faint hover:text-on-chrome-muted'
                : active
                  ? 'bg-selected text-accent-subtle-text'
                  : 'text-tertiary hover:bg-hover hover:text-secondary',
            )}
          >
            <ThemeIcon choice={option.value} />
          </button>
        );
      })}
    </fieldset>
  );
}

function ThemeIcon({ choice }: { choice: ThemeChoice }) {
  const common = {
    width: 15,
    height: 15,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.4,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  };

  if (choice === 'light') {
    return (
      <svg {...common} aria-hidden="true">
        <circle cx="8" cy="8" r="3" />
        <path d="M8 1.5v1.2M8 13.3v1.2M14.5 8h-1.2M2.7 8H1.5M12.6 3.4l-.85.85M4.25 11.75l-.85.85M12.6 12.6l-.85-.85M4.25 4.25l-.85-.85" />
      </svg>
    );
  }

  if (choice === 'dark') {
    return (
      <svg {...common} aria-hidden="true">
        <path d="M13.2 9.6A5.6 5.6 0 0 1 6.4 2.8a5.6 5.6 0 1 0 6.8 6.8Z" />
      </svg>
    );
  }

  return (
    <svg {...common} aria-hidden="true">
      <rect x="1.75" y="2.75" width="12.5" height="8.5" rx="1.5" />
      <path d="M5.5 13.75h5" />
    </svg>
  );
}
