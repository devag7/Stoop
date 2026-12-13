'use client';

import { cn } from '@stoop/ui';
import { type ButtonHTMLAttributes, type ReactNode, forwardRef } from 'react';

/**
 * A button that is only an icon, with its name shown as a tooltip.
 *
 * The label is the accessible name (`aria-label`) and the tooltip text at the
 * same time, so the two can never disagree, and an icon never ships without a
 * name. The tooltip appears on hover and on keyboard focus, after a short delay
 * on hover so sweeping the pointer across a toolbar does not flash every label.
 */
export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  label: string;
  icon: ReactNode;
  /** Where the tooltip opens. Toolbars at the top of a surface want `bottom`. */
  tooltip?: 'top' | 'bottom' | 'none';
  /** A shortcut hint shown after the label in the tooltip, e.g. "⌘K". */
  shortcut?: string;
  size?: 'sm' | 'md' | 'lg';
  /** For the dark frame: muted on-chrome colours instead of the content ones. */
  tone?: 'surface' | 'chrome';
  pressed?: boolean;
}

const SIZES = {
  // 40px on touch screens, where a fingertip needs it; desktop keeps its density.
  sm: 'size-7 rounded-md pointer-coarse:size-10',
  md: 'size-8 rounded-md pointer-coarse:size-10',
  lg: 'size-9 rounded-lg pointer-coarse:size-10',
} as const;

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  {
    label,
    icon,
    tooltip = 'top',
    shortcut,
    size = 'md',
    tone = 'surface',
    pressed,
    className,
    type = 'button',
    ...props
  },
  ref,
) {
  return (
    <button
      aria-label={label}
      aria-pressed={pressed}
      className={cn(
        'group/icon relative inline-flex shrink-0 items-center justify-center',
        'transition-colors duration-fast ease-out disabled:cursor-not-allowed disabled:opacity-40',
        tone === 'chrome'
          ? 'text-on-chrome-muted hover:bg-chrome-hover hover:text-on-chrome'
          : 'text-secondary hover:bg-hover hover:text-primary',
        pressed &&
          (tone === 'chrome' ? 'bg-chrome-active text-on-chrome' : 'bg-active text-primary'),
        SIZES[size],
        className,
      )}
      ref={ref}
      type={type}
      {...props}
    >
      {icon}
      {tooltip === 'none' ? null : (
        <span
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute left-1/2 z-50 -translate-x-1/2 whitespace-nowrap rounded-md',
            'bg-tooltip px-2 py-1 font-medium text-on-tooltip text-xs shadow-md',
            'opacity-0 transition-opacity duration-fast',
            // hover only where a pointer can hover: on a phone a tap leaves the hover "stuck" and the
            // centred label runs off the screen edge. Keyboard focus still shows it.
            '[@media(hover:hover)]:group-hover/icon:opacity-100 [@media(hover:hover)]:group-hover/icon:delay-300 group-focus-visible/icon:opacity-100',
            tooltip === 'top' ? 'bottom-[calc(100%+6px)]' : 'top-[calc(100%+6px)]',
          )}
        >
          {label}
          {shortcut ? <span className="ml-1.5 opacity-60">{shortcut}</span> : null}
        </span>
      )}
    </button>
  );
});
