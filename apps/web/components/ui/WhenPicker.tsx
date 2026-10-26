'use client';

import { Button } from '@/components/ui/Button';
import { MenuDivider, MenuItem } from '@/components/ui/Menu';
import { reminderPresets, toLocalInputValue } from '@/lib/reminders';
import { useMemo, useState } from 'react';

/**
 * "When?" — the five stock times and a custom one.
 *
 * Shared by "Remind me about this" and "Send later", which ask the same question
 * of the same person. Lives inside a `PopoverMenu`: the preset rows are menu
 * items, so the keyboard behaves the way it does everywhere else.
 */
export function WhenPicker({
  heading,
  onBack,
  onPick,
}: {
  heading: string;
  /** Present when this is a step inside a larger menu. */
  onBack?: () => void;
  onPick: (at: Date) => void;
}) {
  // Fixed when the panel opens: presets that drift while you read them are
  // presets you cannot trust ("in 20 minutes" from when?).
  const now = useMemo(() => new Date(), []);
  const presets = useMemo(() => reminderPresets(now), [now]);
  const [custom, setCustom] = useState(false);
  const [value, setValue] = useState(() => toLocalInputValue(new Date(now.getTime() + 3_600_000)));
  const at = value ? new Date(value) : null;
  const valid = at !== null && !Number.isNaN(at.getTime()) && at.getTime() > Date.now();

  return (
    <>
      {onBack ? (
        <button
          className="flex items-center gap-1.5 px-3 py-1.5 font-bold text-primary text-sm hover:bg-hover"
          onClick={onBack}
          role="menuitem"
          type="button"
        >
          <span aria-hidden="true">‹</span>
          {heading}
        </button>
      ) : (
        <p className="px-3 py-1.5 font-bold text-primary text-sm">{heading}</p>
      )}
      <MenuDivider />
      {presets.map((preset) => (
        <MenuItem
          key={preset.id}
          onClick={() => onPick(preset.at)}
          trailing={preset.at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
        >
          {preset.label}
        </MenuItem>
      ))}
      {custom ? (
        <form
          className="flex flex-col gap-2 border-border-subtle border-t px-3 py-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (valid && at) onPick(at);
          }}
        >
          <input
            aria-label="Pick a time"
            className="h-8 rounded-md border border-border-subtle bg-surface px-2 text-primary text-sm"
            min={toLocalInputValue(now)}
            onChange={(event) => setValue(event.target.value)}
            type="datetime-local"
            value={value}
          />
          <Button disabled={!valid} size="sm" type="submit">
            Set time
          </Button>
          {value && !valid ? (
            <p className="text-danger text-xs">Pick a time in the future.</p>
          ) : null}
        </form>
      ) : (
        <MenuItem onClick={() => setCustom(true)} trailing="›">
          Custom time…
        </MenuItem>
      )}
    </>
  );
}
