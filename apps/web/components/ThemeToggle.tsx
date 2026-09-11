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
      className="flex h-9 w-9 items-center justify-center rounded-lg text-on-chrome-muted transition-colors duration-fast ease-out hover:bg-white/10 hover:text-on-chrome"
      onClick={() => {
        const next = dark ? 'light' : 'dark';
        applyTheme(next);
        setDark(!dark);
      }}
      type="button"
    >
      {dark ? (
        <svg aria-hidden="true" className="h-5 w-5" fill="currentColor" viewBox="0 0 20 20">
          <path
            clipRule="evenodd"
            d="M10 2a1 1 0 011 1v1a1 1 0 11-2 0V3a1 1 0 011-1zm4 8a4 4 0 11-8 0 4 4 0 018 0zm-.464 4.95l.707.707a1 1 0 001.414-1.414l-.707-.707a1 1 0 00-1.414 1.414zm2.12-10.607a1 1 0 010 1.414l-.706.707a1 1 0 11-1.414-1.414l.707-.707a1 1 0 011.414 0zM17 11a1 1 0 100-2h-1a1 1 0 100 2h1zm-7 4a1 1 0 011 1v1a1 1 0 11-2 0v-1a1 1 0 011-1zM5.05 6.464A1 1 0 106.465 5.05l-.708-.707a1 1 0 00-1.414 1.414l.707.707zm1.414 8.486l-.707.707a1 1 0 01-1.414-1.414l.707-.707a1 1 0 011.414 1.414zM4 11a1 1 0 100-2H3a1 1 0 000 2h1z"
            fillRule="evenodd"
          />
        </svg>
      ) : (
        <svg aria-hidden="true" className="h-5 w-5" fill="currentColor" viewBox="0 0 20 20">
          <path d="M17.293 13.293A8 8 0 016.707 2.707a8.001 8.001 0 1010.586 10.586z" />
        </svg>
      )}
    </button>
  );
}
