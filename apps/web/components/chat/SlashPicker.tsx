'use client';

import type { SlashCommand } from '@/lib/chat/slash-commands';
import { cn } from '@stoop/ui';

/**
 * What `/` offers — the commands that work *here*, narrowed as you type.
 *
 * Anchored above the composer for the same reason the mention list is: the
 * composer sits at the bottom of the screen, and a list opening downwards would
 * open off it. Names are shown with their arguments so the list teaches the
 * syntax; nobody should have to remember that `/dnd` takes `30m`.
 */
export function SlashPicker({
  id,
  commands,
  active,
  onPick,
  onHover,
}: {
  /** The listbox's id; the composer points `aria-controls` at it. */
  id: string;
  commands: readonly SlashCommand[];
  active: number;
  onPick: (command: SlashCommand) => void;
  onHover: (index: number) => void;
}) {
  if (commands.length === 0) return null;

  return (
    <ul
      aria-label="Commands"
      id={id}
      // biome-ignore lint/a11y/useSemanticElements: the popup half of the composer's combobox; a <select> cannot be one.
      // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: as above.
      role="listbox"
      tabIndex={-1}
      className={cn(
        'absolute right-0 bottom-full left-0 z-50 mb-1 max-h-64 overflow-y-auto rounded-lg',
        'border border-border-subtle bg-surface-raised p-1 shadow-lg',
      )}
    >
      {commands.map((command, index) => (
        // biome-ignore lint/a11y/useKeyWithClickEvents: options are chosen from the keyboard through the composer (↑/↓, Enter, Tab), as the combobox pattern has it.
        <li
          aria-selected={index === active}
          className={cn(
            'flex w-full cursor-default items-baseline gap-2 rounded-md px-2 py-1.5 text-left text-sm pointer-coarse:min-h-10',
            'transition-colors duration-fast ease-out',
            index === active ? 'bg-selected' : 'hover:bg-hover',
          )}
          id={`${id}-${index}`}
          key={command.name}
          // The press is held so the message box keeps its caret; the click
          // (a tap, or a press released on the option) completes.
          onClick={() => onPick(command)}
          onMouseDown={(event) => event.preventDefault()}
          onMouseEnter={() => onHover(index)}
          // biome-ignore lint/a11y/useSemanticElements: an option of the listbox above.
          // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: as above.
          role="option"
          tabIndex={-1}
        >
          <span className="font-bold text-primary">/{command.name}</span>
          {command.args ? (
            <span className="font-mono text-tertiary text-xs">{command.args}</span>
          ) : null}
          <span className="min-w-0 flex-1 truncate text-right text-secondary text-xs">
            {command.description}
          </span>
        </li>
      ))}
    </ul>
  );
}
