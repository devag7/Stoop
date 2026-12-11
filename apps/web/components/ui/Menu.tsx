'use client';

import { cn } from '@stoop/ui';
import { type ReactNode, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

const GUTTER = 8;

/**
 * A menu that opens from a button.
 *
 * Portalled to the body and positioned from the button's rect, because a
 * timeline scrolls and `overflow` clips absolutely-positioned children — an
 * in-flow menu is cut off for the messages at the bottom, which are the ones
 * people act on most. It flips above when there is no room below, and it closes
 * on an outside click, on scroll or resize (a position computed once goes stale
 * the moment the page moves under it), and on Escape.
 *
 * Keyboard: focus moves to the first item on open; arrows, Home and End move
 * between items. `onEscape` lets a menu with an inner view step back before it
 * closes.
 */
export function PopoverMenu({
  anchor,
  onClose,
  onEscape,
  width = 240,
  maxHeight: tallest = 340,
  align = 'right',
  refocusKey,
  children,
}: {
  anchor: HTMLElement | null;
  onClose: () => void;
  /** Return true if handled — the menu then stays open. */
  onEscape?: () => boolean;
  width?: number;
  maxHeight?: number;
  align?: 'left' | 'right';
  /** Changing this refocuses the first item — set it when the content is swapped. */
  refocusKey?: string;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `refocusKey` is the trigger — focus the first control of whichever view is showing.
  useEffect(() => {
    root.current
      ?.querySelector<HTMLElement>('[role="menuitem"], input')
      ?.focus({ preventScroll: true });
  }, [refocusKey]);

  useEffect(() => {
    function onPointerDown(event: PointerEvent) {
      if (
        !root.current?.contains(event.target as Node) &&
        !anchor?.contains(event.target as Node)
      ) {
        close.current();
      }
    }
    // The page moving under the menu closes it; the menu's own list scrolling
    // does not, and neither does a height-only resize. On a phone the address
    // bar sliding away and the keyboard opening are both resizes, and closed
    // the menu mid-use, the custom reminder time among them (found Dec 3).
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && root.current?.contains(event.target)) return;
      close.current();
    };
    let width = window.innerWidth;
    const onResize = () => {
      if (window.innerWidth === width) return;
      width = window.innerWidth;
      close.current();
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [anchor]);

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === 'Escape') {
      // Stopped so Escape closes the menu without also closing whatever it opened over.
      event.stopPropagation();
      if (!onEscape?.()) close.current();
      return;
    }
    // A single letter runs the item that shows it as its shortcut, so the hint
    // beside "Copy link" is a promise the keyboard keeps.
    if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const shortcut = root.current?.querySelector<HTMLElement>(
        `[role="menuitem"][data-shortcut="${CSS.escape(event.key.toUpperCase())}"]:not(:disabled)`,
      );
      if (shortcut) {
        event.preventDefault();
        shortcut.click();
        return;
      }
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    if (items.length === 0) return;
    event.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const target =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : event.key === 'ArrowDown'
            ? (at + 1) % items.length
            : (at - 1 + items.length) % items.length;
    items[target]?.focus();
  }

  const rect = anchor?.getBoundingClientRect();
  if (!rect) return null;
  // Never taller than the screen, which on a phone with the keyboard up is short.
  const maxHeight = Math.min(tallest, window.innerHeight - GUTTER * 2);
  const below = window.innerHeight - rect.bottom > maxHeight + GUTTER;
  const top = below ? rect.bottom + 4 : Math.max(GUTTER, rect.top - maxHeight - 4);
  const preferred = align === 'right' ? rect.right - width : rect.left;
  const left = Math.min(Math.max(GUTTER, preferred), window.innerWidth - width - GUTTER);

  return createPortal(
    <div
      className="fixed z-50 flex flex-col overflow-y-auto rounded-xl border border-border-subtle bg-surface-raised py-1.5 shadow-lg"
      onKeyDown={onKeyDown}
      ref={root}
      role="menu"
      style={{ top, left, width, maxHeight }}
    >
      {children}
    </div>,
    document.body,
  );
}

export function MenuDivider() {
  return <div aria-hidden="true" className="my-1 h-px bg-border-subtle" />;
}

export function MenuItem({
  children,
  onClick,
  danger = false,
  disabled = false,
  trailing,
  title,
  icon,
  label,
}: {
  children: ReactNode;
  onClick: () => void;
  /** An accessible name, when the visible text is not the right one (an emoji). */
  label?: string;
  danger?: boolean;
  disabled?: boolean;
  /** A keyboard shortcut or a short hint, right-aligned and quiet. */
  trailing?: string;
  title?: string;
  /** A Phosphor icon at 16px, in the leading column. */
  icon?: ReactNode;
}) {
  return (
    <button
      className={cn(
        'mx-1 flex w-[calc(100%-0.5rem)] items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm',
        'transition-colors duration-fast ease-out focus-visible:outline-none disabled:opacity-40',
        danger
          ? 'text-danger hover:bg-danger-bg focus-visible:bg-danger-bg'
          : 'text-primary hover:bg-hover focus-visible:bg-hover',
      )}
      aria-label={label}
      data-shortcut={trailing && /^[A-Z]$/.test(trailing) ? trailing : undefined}
      disabled={disabled}
      onClick={onClick}
      role="menuitem"
      title={title}
      type="button"
    >
      {icon ? (
        <span
          aria-hidden="true"
          className={cn('flex shrink-0', danger ? 'text-danger' : 'text-secondary')}
        >
          {icon}
        </span>
      ) : null}
      <span className="min-w-0 flex-1">{children}</span>
      {trailing ? <span className="shrink-0 text-tertiary text-xs">{trailing}</span> : null}
    </button>
  );
}
