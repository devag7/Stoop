import { PRIORITY_LABEL, PRIORITY_TEXT, type Priority } from '@/lib/work-items';
import { cn } from '@sprintwire/ui';

export interface PriorityIconProps {
  priority: Priority;
  /**
   * When the priority is already spelled out next to the icon, the icon is
   * decoration and should not be announced twice.
   */
  decorative?: boolean;
  className?: string;
}

/** How many of the three bars are filled. Urgent gets its own glyph. */
const FILLED: Record<Priority, number> = {
  urgent: 3,
  high: 3,
  medium: 2,
  low: 1,
  none: 0,
};

/**
 * Priority as a shape, not only a colour.
 *
 * Colour is never the only signal (packages/ui/README.md): the bar count reads
 * at a glance without hue, and urgent is a different glyph entirely so it can
 * never be confused with "high" by a viewer who cannot separate red from
 * orange. Everything is drawn in `currentColor`, so one class sets the hue and
 * both themes stay correct.
 */
export function PriorityIcon({ priority, decorative = false, className }: PriorityIconProps) {
  const label = PRIORITY_LABEL[priority];
  const tone = cn('shrink-0', PRIORITY_TEXT[priority], className);
  const hidden = decorative || undefined;

  if (priority === 'urgent') {
    return (
      <svg
        width="14"
        height="14"
        viewBox="0 0 14 14"
        className={tone}
        role="img"
        aria-label={label}
        aria-hidden={hidden}
      >
        <circle
          cx="7"
          cy="7"
          r="5.6"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          opacity="0.5"
        />
        <path d="M7 3.9v3.6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        <circle cx="7" cy="10.1" r="0.95" fill="currentColor" />
      </svg>
    );
  }

  const filled = FILLED[priority];

  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 14 14"
      className={tone}
      role="img"
      aria-label={label}
      aria-hidden={hidden}
    >
      {[0, 1, 2].map((bar) => (
        <rect
          key={bar}
          x={1.4 + bar * 4.1}
          y={10.4 - bar * 3}
          width="3"
          height={3 + bar * 3}
          rx="1"
          fill="currentColor"
          opacity={bar < filled ? 1 : 0.3}
        />
      ))}
    </svg>
  );
}
