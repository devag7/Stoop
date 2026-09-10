'use client';

import { cn } from '@sprintwire/ui';

export interface MentionCandidate {
  type: 'user' | 'team' | 'work_item';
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
  candidates,
  active,
  onPick,
  onHover,
}: {
  candidates: MentionCandidate[];
  active: number;
  onPick: (candidate: MentionCandidate) => void;
  onHover: (index: number) => void;
}) {
  if (candidates.length === 0) return null;

  return (
    <ul
      // Anchored above the composer, because the composer sits at the bottom of
      // the screen and a list dropping downwards would open off-screen.
      className={cn(
        'absolute right-0 bottom-full left-0 z-50 mb-1 max-h-56 overflow-y-auto rounded-lg',
        'border border-border-subtle bg-surface-raised p-1 shadow-lg',
      )}
    >
      {candidates.map((candidate, index) => (
        <li key={`${candidate.type}:${candidate.id}`}>
          <button
            type="button"
            // `onMouseDown` rather than `onClick`: a click would blur the
            // textarea first, and the insertion needs the caret still in it.
            onMouseDown={(event) => {
              event.preventDefault();
              onPick(candidate);
            }}
            onMouseEnter={() => onHover(index)}
            className={cn(
              'flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm',
              'transition-colors duration-fast ease-out',
              index === active ? 'bg-selected' : 'hover:bg-hover',
            )}
          >
            <span className="w-10 shrink-0 font-mono text-2xs text-tertiary uppercase tracking-caps">
              {candidate.type === 'user' ? 'Who' : candidate.type === 'team' ? 'Team' : 'Task'}
            </span>
            <span className="min-w-0 flex-1 truncate text-primary">{candidate.label}</span>
            {candidate.detail ? (
              <span className="shrink-0 truncate text-tertiary text-xs">{candidate.detail}</span>
            ) : null}
          </button>
        </li>
      ))}
    </ul>
  );
}
