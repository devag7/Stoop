'use client';

import { Desktop, Moon, Sun } from '@phosphor-icons/react';
import { cn } from '@stoop/ui';
import { useEffect, useState } from 'react';

/**
 * The viewer has three states, not two — see packages/ui/README.md. "System"
 * is a real choice and the default, so it gets its own control rather than
 * being the thing you land on by clearing a checkbox.
 */
export type ThemeChoice = 'system' | 'light' | 'dark';

export const THEME_STORAGE_KEY = 'stoop.theme';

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

export function applyTheme(choice: ThemeChoice) {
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
  if (choice === 'light') return <Sun aria-hidden="true" size={16} />;
  if (choice === 'dark') return <Moon aria-hidden="true" size={16} />;
  return <Desktop aria-hidden="true" size={16} />;
}

/**
 * One click between light and dark, for the rail — the Slack arrangement.
 *
 * "Match system" stays in the user menu's three-way control. Here, the current
 * look is whatever is on screen: an explicit choice, or the OS setting when
 * there is none.
 */
export function ThemeSwitch() {
  const [dark, setDark] = useState(false);

  useEffect(() => {
    const stored = readStoredTheme();
    setDark(
      stored === 'dark' ||
        (stored === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches),
    );
  }, []);

  return (
    <button
      aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
      className="flex h-9 w-9 items-center justify-center rounded-lg text-on-chrome-muted transition-colors duration-fast ease-out hover:bg-chrome-hover hover:text-on-chrome"
      onClick={() => {
        const next = dark ? 'light' : 'dark';
        applyTheme(next);
        setDark(!dark);
      }}
      type="button"
    >
      {dark ? <Sun aria-hidden="true" size={20} /> : <Moon aria-hidden="true" size={20} />}
    </button>
  );
}
