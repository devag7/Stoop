import { STATE_TEXT, type StateGroup } from '@/lib/work-items';
import { cn } from '@sprintwire/ui';

export interface StateDotProps {
  group: StateGroup;
  /** Set when no adjacent text names the state. */
  label?: string;
  className?: string;
}

/**
 * The state marker, drawn from the group rather than from the state's stored
 * hex colour.
 *
 * Workflow states are user-editable and carry their own colour, but the five
 * *groups* have fixed hues by design — that is what makes a board readable at a
 * glance and what makes "started" mean the same thing in the board, the list
 * and the table. A per-state hex would also be a raw colour value inside a
 * component, which the design system forbids outright.
 *
 * Each group draws a different figure: an open ring for backlog, a dashed ring
 * for unstarted, a half-filled ring for started, a full disc for completed, and
 * a struck-through ring for cancelled. Hue is the accent, not the message.
 */
export function StateDot({ group, label, className }: StateDotProps) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      className={cn('shrink-0', STATE_TEXT[group], className)}
      role="img"
      aria-label={label ?? ''}
      aria-hidden={label ? undefined : true}
    >
      {group === 'completed' ? (
        <circle cx="6" cy="6" r="5" fill="currentColor" />
      ) : (
        <circle
          cx="6"
          cy="6"
          r="4.6"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeDasharray={group === 'unstarted' ? '2.4 1.8' : undefined}
        />
      )}
      {group === 'started' ? <path d="M6 2.4A3.6 3.6 0 0 1 6 9.6Z" fill="currentColor" /> : null}
      {group === 'cancelled' ? (
        <path d="M3.6 6h4.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      ) : null}
    </svg>
  );
}
