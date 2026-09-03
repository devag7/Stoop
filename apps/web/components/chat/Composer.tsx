'use client';

import { cn } from '@sprintwire/ui';
import { type KeyboardEvent, useRef, useState } from 'react';

/**
 * Where a message is written.
 *
 * Enter sends and Shift+Enter breaks the line, which is the convention every
 * chat tool shares and the one place familiarity beats invention outright.
 *
 * The field grows with its content up to a ceiling rather than scrolling from
 * the first wrap, because a composer that hides the start of what you are
 * writing makes people paste from somewhere else.
 */
export function Composer({
  channelName,
  disabled = false,
  onSend,
  onTyping,
}: {
  channelName: string;
  disabled?: boolean;
  onSend: (body: string) => Promise<void> | void;
  onTyping?: () => void;
}) {
  const [value, setValue] = useState('');
  const [sending, setSending] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);

  async function send() {
    const body = value.trim();
    if (!body || sending || disabled) return;

    // Cleared before the await, not after. The optimistic write puts the
    // message on screen immediately, and a field that still held the text
    // would read as though nothing had happened.
    setValue('');
    setSending(true);
    try {
      await onSend(body);
    } catch {
      // Put it back rather than losing what someone typed.
      setValue(body);
    } finally {
      setSending(false);
      field.current?.focus();
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  }

  return (
    <div className="shrink-0 border-border-subtle border-t bg-surface px-4 py-3">
      <div
        className={cn(
          'flex items-end gap-2 rounded-lg border border-border-default bg-canvas px-2.5 py-2',
          'transition-colors duration-fast ease-out focus-within:border-border-accent',
          disabled && 'opacity-60',
        )}
      >
        <textarea
          ref={field}
          rows={1}
          value={value}
          disabled={disabled}
          onChange={(event) => {
            setValue(event.target.value);
            onTyping?.();
          }}
          onKeyDown={onKeyDown}
          placeholder={disabled ? 'Join the channel to post' : `Message #${channelName}`}
          aria-label={`Message ${channelName}`}
          className={cn(
            'max-h-40 min-h-6 flex-1 resize-none bg-transparent text-primary text-sm',
            'placeholder:text-tertiary focus:outline-none',
          )}
        />

        <button
          type="button"
          onClick={() => void send()}
          disabled={disabled || sending || value.trim().length === 0}
          aria-label="Send message"
          className={cn(
            'flex size-7 shrink-0 items-center justify-center rounded-md',
            'bg-accent text-on-accent transition-opacity duration-fast ease-out',
            'disabled:cursor-not-allowed disabled:opacity-40',
          )}
        >
          <SendIcon />
        </button>
      </div>
    </div>
  );
}

function SendIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2 7h9M7.5 3.5 11 7l-3.5 3.5" />
    </svg>
  );
}
