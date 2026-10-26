'use client';

import { cn } from '@sprintwire/ui';
import { useEffect, useState } from 'react';

/**
 * What the keyboard does, on the key that asks.
 *
 * `⌘/` in every chat tool worth copying, and it earns its place for one
 * reason: shortcuts that are not discoverable are shortcuts nobody uses, and
 * a product whose keyboard story is "read the docs" has no keyboard story.
 *
 * The list is written by hand rather than derived from the handlers. A derived
 * list is a list that goes stale in the opposite direction — it stays right
 * about bindings that exist and says nothing about the one somebody forgot to
 * register, which is the failure worth catching. Keeping it by hand means a new
 * binding is a two-line change in two places, and both are here in this file's
 * blast radius.
 */

interface Shortcut {
  keys: string[];
  what: string;
}

const GROUPS: Array<{ heading: string; shortcuts: Shortcut[] }> = [
  {
    heading: 'Anywhere',
    shortcuts: [
      { keys: ['mod', 'K'], what: 'Search and jump to anything' },
      { keys: ['mod', '/'], what: 'This list' },
      { keys: ['Esc'], what: 'Close whatever is open' },
    ],
  },
  {
    heading: 'Writing a message',
    shortcuts: [
      { keys: ['Enter'], what: 'Send' },
      { keys: ['Shift', 'Enter'], what: 'New line' },
      { keys: ['@'], what: 'Mention a person, a team or a task' },
      { keys: ['/'], what: 'Commands: status, dnd, shrug, topic, mute, leave' },
      { keys: ['↑', '↓'], what: 'Move through the mention or command list' },
      { keys: ['↑'], what: 'In an empty box: edit your last message' },
    ],
  },
  {
    heading: 'On a message',
    shortcuts: [
      { keys: ['Enter'], what: 'Save an edit' },
      { keys: ['Esc'], what: 'Cancel an edit' },
      { keys: ['↑', '↓'], what: 'Move through the ⋮ menu; Esc steps back' },
    ],
  },
  {
    heading: 'On a board',
    shortcuts: [
      { keys: ['Space'], what: 'Pick a card up, and put it down' },
      { keys: ['←', '→'], what: 'Move a held card between columns' },
      { keys: ['↑', '↓'], what: 'Move a held card within a column' },
    ],
  },
];

export function Shortcuts() {
  const [open, setOpen] = useState(false);
  const [mac, setMac] = useState(false);

  useEffect(() => {
    setMac(/mac/i.test(navigator.platform));
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === '/' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setOpen((value) => !value);
        return;
      }
      if (event.key === 'Escape') setOpen(false);
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-overlay p-6 pt-24">
      {/*
        A button rather than a div with a click handler. Clicking outside is a
        convenience for pointer users and Escape is the real path, but making it
        a button means it is focusable and announced instead of being an
        invisible trap for anyone not using a mouse.
      */}
      <button
        aria-label="Close"
        className="absolute inset-0 cursor-default"
        onClick={() => setOpen(false)}
        tabIndex={-1}
        type="button"
      />

      {/*
        A real `<dialog>`, kept open by the `open` attribute rather than
        `showModal()`: the native modal renders in the top layer with its own
        backdrop, which would sit above this one and ignore the theme.
      */}
      <dialog
        aria-label="Keyboard shortcuts"
        aria-modal="true"
        className={cn(
          'relative w-full max-w-lg overflow-hidden rounded-xl border border-border-subtle',
          'bg-surface text-primary shadow-xl',
        )}
        open
      >
        <header className="flex items-center justify-between border-border-subtle border-b px-4 py-3">
          <h2 className="font-display font-semibold text-primary text-sm">Keyboard shortcuts</h2>
          <button
            aria-label="Close"
            className="rounded px-1.5 text-tertiary transition-colors duration-fast ease-out hover:text-primary"
            onClick={() => setOpen(false)}
            type="button"
          >
            ×
          </button>
        </header>

        <div className="max-h-[60vh] overflow-y-auto px-4 py-3">
          {GROUPS.map((group) => (
            <section className="mb-3 last:mb-0" key={group.heading}>
              <p className="mb-1.5 label-caps">{group.heading}</p>
              <ul className="flex flex-col gap-1">
                {group.shortcuts.map((shortcut) => (
                  <li className="flex items-center gap-3" key={shortcut.what}>
                    <span className="flex shrink-0 gap-1">
                      {shortcut.keys.map((key) => (
                        <kbd
                          className="min-w-6 rounded border border-border-default bg-subtle px-1.5 py-0.5 text-center font-mono text-[10.5px] text-secondary"
                          key={key}
                        >
                          {key === 'mod' ? (mac ? '⌘' : 'Ctrl') : key}
                        </kbd>
                      ))}
                    </span>
                    <span className="text-secondary text-xs">{shortcut.what}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </dialog>
    </div>
  );
}
