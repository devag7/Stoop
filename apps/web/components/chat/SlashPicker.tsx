'use client';

import type { SlashCommand } from '@/lib/chat/slash-commands';
import { cn } from '@sprintwire/ui';

/**
 * What `/` offers — the commands that work *here*, narrowed as you type.
 *
 * Anchored above the composer for the same reason the mention list is: the
 * composer sits at the bottom of the screen, and a list opening downwards would
 * open off it. Names are shown with their arguments so the list teaches the
 * syntax; nobody should have to remember that `/dnd` takes `30m`.
 */
export function SlashPicker({
  commands,
  active,
  onPick,
  onHover,
}: {
  commands: readonly SlashCommand[];
  active: number;
  onPick: (command: SlashCommand) => void;
  onHover: (index: number) => void;
}) {
  if (commands.length === 0) return null;

  return (
    <ul
      aria-label="Commands"
      className={cn(
        'absolute right-0 bottom-full left-0 z-50 mb-1 max-h-64 overflow-y-auto rounded-lg',
        'border border-border-subtle bg-surface-raised p-1 shadow-lg',
      )}
    >
      {commands.map((command, index) => (
        <li key={command.name}>
          <button
            className={cn(
              'flex w-full items-baseline gap-2 rounded-md px-2 py-1.5 text-left text-sm',
              'transition-colors duration-fast ease-out',
              index === active ? 'bg-selected' : 'hover:bg-hover',
            )}
            // `onMouseDown`, not `onClick`: a click blurs the textarea first, and the
            // completion needs the caret still in it.
            onMouseDown={(event) => {
              event.preventDefault();
              onPick(command);
            }}
            onMouseEnter={() => onHover(index)}
            type="button"
          >
            <span className="font-bold text-primary">/{command.name}</span>
            {command.args ? (
              <span className="font-mono text-tertiary text-xs">{command.args}</span>
            ) : null}
            <span className="min-w-0 flex-1 truncate text-right text-secondary text-xs">
              {command.description}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
