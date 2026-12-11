'use client';

import { OPEN_SHORTCUTS, isTyping } from '@/lib/shortcuts';
import { X } from '@phosphor-icons/react';
import { cn } from '@stoop/ui';
import { useEffect, useRef, useState } from 'react';

/**
 * What the keyboard does, on the key that asks.
 *
 * `⌘/` (and `?` anywhere outside a text box, or "Keyboard shortcuts" in your
 * menu) opens it, because shortcuts that are not discoverable are shortcuts
 * nobody uses.
 *
 * The list is written by hand rather than derived from the handlers. A derived
 * list stays right about bindings that exist and says nothing about the one
 * somebody forgot to register, which is the failure worth catching. A new
 * binding is a line here as well as its handler.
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
      { keys: ['alt', '↑'], what: 'Previous conversation in the sidebar' },
      { keys: ['alt', '↓'], what: 'Next conversation in the sidebar' },
      { keys: ['alt', 'Shift', '↓'], what: 'Next conversation with something new' },
      { keys: ['mod', '/'], what: 'This list (or ? outside a text box)' },
      { keys: ['Esc'], what: 'Close the menu, panel, thread or dialog that is open' },
    ],
  },
  {
    heading: 'Writing a message',
    shortcuts: [
      { keys: ['Enter'], what: 'Send' },
      { keys: ['Shift', 'Enter'], what: 'New line' },
      { keys: ['mod', 'B'], what: 'Bold' },
      { keys: ['mod', 'I'], what: 'Italic' },
      { keys: ['@'], what: 'Mention a person or a team' },
      { keys: ['/'], what: 'Commands: status, dnd, shrug, topic, mute, leave' },
      { keys: ['↑', '↓'], what: 'Move through the mention or command list; Tab picks' },
      { keys: ['↑'], what: 'In an empty box: edit your last message' },
    ],
  },
  {
    heading: 'On a message',
    shortcuts: [
      { keys: ['Enter'], what: 'Save an edit' },
      { keys: ['Esc'], what: 'Cancel an edit' },
      { keys: ['↑', '↓'], what: 'Move through the ⋯ menu; Home and End jump' },
      { keys: ['U'], what: 'In the ⋯ menu: mark unread' },
      { keys: ['L'], what: 'In the ⋯ menu: copy the link' },
      { keys: ['P'], what: 'In the ⋯ menu: pin or unpin' },
      { keys: ['E'], what: 'In the ⋯ menu: edit' },
    ],
  },
  {
    heading: 'Search and files',
    shortcuts: [
      { keys: ['↑', '↓'], what: 'Move through results' },
      { keys: ['Enter'], what: 'Open the result' },
      { keys: ['Shift', 'Enter'], what: 'Search by meaning instead of words' },
      { keys: ['←', '→'], what: 'In a file preview: previous and next file' },
    ],
  },
];

export function Shortcuts() {
  const [open, setOpen] = useState(false);
  const [mac, setMac] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);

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
      // `?` is Shift+/ on most layouts. Only outside text: in the composer it
      // is a question mark.
      if (
        event.key === '?' &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !isTyping(event.target)
      ) {
        event.preventDefault();
        setOpen(true);
      }
    }
    const onAsk = () => setOpen(true);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener(OPEN_SHORTCUTS, onAsk);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener(OPEN_SHORTCUTS, onAsk);
    };
  }, []);

  // The browser's modal dialog: the page behind is inert, Tab stays inside,
  // Escape closes, and focus goes back to what had it when it closes.
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    else if (!open && element.open) element.close();
  }, [open]);

  return (
    <dialog
      aria-labelledby="shortcuts-title"
      className={cn(
        'mx-auto mt-[12vh] w-[min(32rem,calc(100vw-2rem))] overflow-hidden rounded-xl border border-border-subtle p-0',
        'bg-surface text-primary shadow-xl backdrop:bg-overlay open:animate-arrive',
      )}
      // Escape arrives as `cancel`; keep React's state in step with it.
      onCancel={(event) => {
        event.preventDefault();
        setOpen(false);
      }}
      onClose={() => setOpen(false)}
      // A press on the backdrop lands on the dialog element itself.
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) setOpen(false);
      }}
      ref={dialog}
    >
      <header className="flex items-center justify-between border-border-subtle border-b px-4 py-3">
        <h2 className="font-display font-semibold text-primary text-sm" id="shortcuts-title">
          Keyboard shortcuts
        </h2>
        <button
          aria-label="Close"
          className="flex size-7 items-center justify-center rounded-md text-tertiary transition-colors duration-fast ease-out hover:bg-hover hover:text-primary pointer-coarse:size-10"
          onClick={() => setOpen(false)}
          type="button"
        >
          <X aria-hidden="true" size={16} />
        </button>
      </header>

      <div className="max-h-[65vh] overflow-y-auto px-4 py-3">
        {GROUPS.map((group) => (
          <section
            aria-labelledby={`shortcuts-${slug(group.heading)}`}
            className="mb-4 last:mb-0"
            key={group.heading}
          >
            <h3 className="mb-1.5 label-caps" id={`shortcuts-${slug(group.heading)}`}>
              {group.heading}
            </h3>
            <dl className="flex flex-col gap-1">
              {group.shortcuts.map((shortcut) => (
                <div className="flex items-center gap-3" key={shortcut.what}>
                  <dt className="flex w-28 shrink-0 gap-1">
                    {shortcut.keys.map((key) => (
                      <kbd
                        className="min-w-6 rounded border border-border-default bg-subtle px-1.5 py-0.5 text-center font-mono text-2xs text-secondary"
                        key={key}
                      >
                        {label(key, mac)}
                      </kbd>
                    ))}
                  </dt>
                  <dd className="text-secondary text-xs">{shortcut.what}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </dialog>
  );
}

function label(key: string, mac: boolean): string {
  if (key === 'mod') return mac ? '⌘' : 'Ctrl';
  if (key === 'alt') return mac ? '⌥' : 'Alt';
  return key;
}

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z]+/g, '-');
}
