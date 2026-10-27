'use client';

import { PopoverMenu } from '@/components/ui/Menu';
import { WhenPicker } from '@/components/ui/WhenPicker';
import { CaretDown } from '@phosphor-icons/react';
import { cn } from '@stoop/ui';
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
          'flex h-8 w-7 shrink-0 items-center justify-center',
          'transition-colors duration-fast ease-out enabled:hover:bg-accent-hover',
          'disabled:cursor-not-allowed',
        )}
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
        ref={button}
        title={disabled && disabledReason ? disabledReason : 'Send later'}
        type="button"
      >
        <CaretDown aria-hidden="true" size={14} weight="bold" />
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
