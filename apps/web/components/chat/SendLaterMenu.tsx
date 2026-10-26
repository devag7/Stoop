'use client';

import { PopoverMenu } from '@/components/ui/Menu';
import { WhenPicker } from '@/components/ui/WhenPicker';
import { cn } from '@sprintwire/ui';
import { useRef, useState } from 'react';

/**
 * The chevron beside Send: "send this later".
 *
 * Slack's shape — one small control on the send button, not a second button in
 * the toolbar — because sending now is the ninety-nine percent case and the
 * other one should be findable without being in the way.
 */
export function SendLaterMenu({
  onPick,
  disabled = false,
  disabledReason,
}: {
  onPick: (at: Date) => void;
  disabled?: boolean;
  /** Shown on hover when the control is unavailable, so a greyed control explains itself. */
  disabledReason?: string;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);

  const close = () => {
    setOpen(false);
    button.current?.focus({ preventScroll: true });
  };

  return (
    <>
      <button
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label="Send later"
        className={cn(
          'flex h-7 w-5 shrink-0 items-center justify-center rounded-r-md',
          'bg-accent text-on-accent transition-colors duration-fast ease-out',
          'border-l border-on-accent/25 hover:bg-accent-hover',
          'disabled:cursor-not-allowed disabled:border-transparent disabled:bg-transparent disabled:text-tertiary',
        )}
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
        ref={button}
        title={disabled && disabledReason ? disabledReason : 'Send later'}
        type="button"
      >
        <svg
          aria-hidden="true"
          fill="none"
          height="10"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="1.6"
          viewBox="0 0 10 10"
          width="10"
        >
          <path d="M2 3.5 5 6.5 8 3.5" />
        </svg>
      </button>
      {open ? (
        <PopoverMenu anchor={button.current} onClose={close} width={260}>
          <WhenPicker
            heading="Schedule message"
            onPick={(at) => {
              close();
              onPick(at);
            }}
          />
        </PopoverMenu>
      ) : null}
    </>
  );
}
