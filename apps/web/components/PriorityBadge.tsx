import { PRIORITY_DOT, PRIORITY_LABEL, PRIORITY_TEXT, type Priority } from '@/lib/work-items';
import { cn } from '@sprintwire/ui';

/**
 * A priority, said in words with a dot of its colour.
 *
 * Words rather than the bar glyph wherever there is room: "High" is read at a
 * glance by someone who never learned what three filled bars mean. Nothing is
 * drawn for no priority — a badge on every card saying so is noise.
 */
export function PriorityBadge({ priority, className }: { priority: Priority; className?: string }) {
  if (priority === 'none') return null;

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 whitespace-nowrap font-bold text-[11px]',
        PRIORITY_TEXT[priority],
        className,
      )}
    >
      <span aria-hidden="true" className={cn('size-1.5 rounded-full', PRIORITY_DOT[priority])} />
      {PRIORITY_LABEL[priority]}
    </span>
  );
}
