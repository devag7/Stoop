'use client';

import { cn } from '@stoop/ui';

export interface MentionCandidate {
  type: 'user' | 'team';
  id: string;
  /** What gets typed into the message. */
  label: string;
  detail: string | null;
}

/**
 * What `@` offers.
 *
 * Both kinds in one list rather than two pickers behind two sigils. A person
 * writing "blocked on @" is thinking about the blocker, not about whether it is
 * a colleague or a ticket, and asking them to remember which key summons which
 * is the kind of small tax that makes people stop using a feature.
 */
export function MentionPicker({
  id,
  candidates,
  active,
  onPick,
  onHover,
}: {
  /** The listbox's id; the composer points `aria-controls` at it. */
  id: string;
  candidates: MentionCandidate[];
  active: number;
  onPick: (candidate: MentionCandidate) => void;
  onHover: (index: number) => void;
}) {
  if (candidates.length === 0) return null;

  return (
    // The listbox half of the composer's combobox: the caret stays in the
    // message box, ↑/↓ move `aria-activedescendant`, and each option is
    // announced as it becomes the active one.
    <ul
      aria-label="People and teams"
      id={id}
      // biome-ignore lint/a11y/useSemanticElements: the popup half of the composer's combobox; a <select> cannot be one.
      // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: as above.
      role="listbox"
      tabIndex={-1}
      // Anchored above the composer, because the composer sits at the bottom of
      // the screen and a list dropping downwards would open off-screen.
      className={cn(
        'absolute right-0 bottom-full left-0 z-50 mb-1 max-h-56 overflow-y-auto rounded-lg',
        'border border-border-subtle bg-surface-raised p-1 shadow-lg',
      )}
    >
      {candidates.map((candidate, index) => (
        // biome-ignore lint/a11y/useKeyWithClickEvents: options are chosen from the keyboard through the composer (↑/↓, Enter, Tab), as the combobox pattern has it.
        <li
          aria-selected={index === active}
          className={cn(
            'flex w-full cursor-default items-center gap-2 rounded-md px-2 py-1 text-left text-sm pointer-coarse:min-h-10',
            'transition-colors duration-fast ease-out',
            index === active ? 'bg-selected' : 'hover:bg-hover',
          )}
          id={`${id}-${index}`}
          key={`${candidate.type}:${candidate.id}`}
          // The press is held so the message box keeps its caret; the click
          // (a tap, or a press released on the option) picks.
          onClick={() => onPick(candidate)}
          onMouseDown={(event) => event.preventDefault()}
          onMouseEnter={() => onHover(index)}
          // biome-ignore lint/a11y/useSemanticElements: an option of the listbox above.
          // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: as above.
          role="option"
          tabIndex={-1}
        >
          <span className="w-10 shrink-0 label-caps">
            {candidate.type === 'user' ? 'Who' : 'Team'}
          </span>
          <span className="min-w-0 flex-1 truncate text-primary">{candidate.label}</span>
          {candidate.detail ? (
            <span className="shrink-0 truncate text-tertiary text-xs">{candidate.detail}</span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
