'use client';

import { type RefObject, useEffect, useRef } from 'react';

const ITEMS = ['menuitem', 'menuitemradio', 'menuitemcheckbox']
  .map((role) => `[role="${role}"]:not([disabled])`)
  .join(', ');

/**
 * Focus for a hand-made popover: the channel's ⋯ menu, your menu, the members
 * list, the workspace switcher, "New message".
 *
 * - Opening moves focus inside (the first item, or `initial`), so a keyboard
 *   user lands on what they opened instead of staying on the trigger with the
 *   popover out of reach.
 * - Escape closes it and puts focus back on what opened it. So does closing
 *   it any other way while focus is inside (picking an item); a click on
 *   another control leaves focus on that control.
 * - With `menu`, ↑/↓/Home/End move between its items (menuitem, and the
 *   radio and checkbox kinds), as the ARIA menu pattern promises anyone the
 *   role is announced to.
 *
 * The shared `Menu` component does all of this for itemised menus; this is
 * for popovers whose content is richer than a list of items.
 */
export function usePopover({
  open,
  panel,
  onClose,
  menu = false,
  initial,
}: {
  open: boolean;
  panel: RefObject<HTMLElement | null>;
  onClose: () => void;
  menu?: boolean;
  /** What takes focus on opening, if not the first control. */
  initial?: RefObject<HTMLElement | null>;
}): void {
  const opener = useRef<HTMLElement | null>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const element = panel.current;
    const first =
      initial?.current ??
      element?.querySelector<HTMLElement>(
        menu ? ITEMS : 'input, textarea, button:not([disabled]), a[href], [tabindex="0"]',
      );
    first?.focus({ preventScroll: true });

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        close.current();
        return;
      }
      if (!menu || !element?.contains(document.activeElement)) return;
      const items = Array.from(element.querySelectorAll<HTMLElement>(ITEMS));
      if (items.length === 0) return;
      const at = items.indexOf(document.activeElement as HTMLElement);
      const go = (index: number) => {
        event.preventDefault();
        items[(index + items.length) % items.length]?.focus();
      };
      if (event.key === 'ArrowDown') go(at + 1);
      else if (event.key === 'ArrowUp') go(at - 1);
      else if (event.key === 'Home') go(0);
      else if (event.key === 'End') go(items.length - 1);
    }
    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      // Closing with focus inside (Escape, an item chosen) hands it back;
      // focus left elsewhere by a click outside stays where it was put.
      const focus = document.activeElement;
      const inside = focus === document.body || (focus && element?.contains(focus));
      if (inside && opener.current?.isConnected) opener.current.focus({ preventScroll: true });
    };
  }, [open, panel, menu, initial]);
}
