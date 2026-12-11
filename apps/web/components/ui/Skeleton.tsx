import { cn } from '@stoop/ui';

/**
 * A placeholder shaped like the thing it is standing in for.
 *
 * A soft band of light crosses it (`shimmer` in globals.css, a transform on a
 * pseudo-element), which reads as "on its way" where a pulse reads as
 * "stuck". `prefers-reduced-motion` stops the band; the block still reads as
 * a placeholder without it, so nothing is lost.
 */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn('shimmer rounded-md bg-muted', className)} />;
}

const MESSAGE_KEYS = ['m1', 'm2', 'm3', 'm4'] as const;
const MESSAGE_WIDTHS = ['w-4/5', 'w-3/5', 'w-11/12'] as const;

/**
 * Loading state for a conversation.
 *
 * Alternating widths and an avatar column, because a channel is read as a
 * ragged left-aligned stack — three identical bars read as a table.
 *
 * `align="end"` sits the rows at the bottom of the scroller, where the
 * message list puts the newest messages, so the real conversation replaces
 * the placeholder in place instead of the page jumping down when it loads.
 */
export function ChannelSkeleton({ align = 'start' }: { align?: 'start' | 'end' }) {
  return (
    <output
      className={cn(
        'px-5 py-5',
        align === 'end' ? 'flex flex-1 flex-col justify-end pt-4 pb-2' : 'block',
      )}
    >
      <span className="sr-only">Loading messages</span>
      <div className="flex flex-col gap-5">
        {MESSAGE_KEYS.map((key, index) => (
          <div key={key} className="flex gap-2.5">
            <Skeleton className="size-9 shrink-0 rounded-lg" />
            <div className="min-w-0 flex-1">
              <Skeleton className="h-3.5 w-28" />
              <Skeleton className={cn('mt-2 h-3.5', MESSAGE_WIDTHS[index % 3])} />
            </div>
          </div>
        ))}
      </div>
    </output>
  );
}

const ROW_KEYS = ['r1', 'r2', 'r3', 'r4', 'r5'] as const;
const TITLE_WIDTHS = ['w-40', 'w-56', 'w-32', 'w-48', 'w-36'] as const;
const LINE_WIDTHS = ['w-3/4', 'w-1/2', 'w-2/3', 'w-3/5', 'w-4/5'] as const;

/**
 * Loading state for a full-width list, shaped like its rows.
 *
 * A list of documents is one line behind a small icon; a list of saved items
 * has a checkbox and two lines; a list of people has an avatar. Standing a
 * conversation skeleton in for all of them made every list jump when its
 * rows arrived. The padding and border are the rows' own (`ROW`).
 */
export function ListSkeleton({
  label,
  lead = 'none',
  lines = 1,
  trailing = false,
  rows = 5,
  flush = false,
}: {
  /** Read out in place of the rows: "Loading documents". */
  label: string;
  lead?: 'avatar' | 'icon' | 'check' | 'none';
  lines?: 1 | 2;
  /** A control or timestamp at the row's end. */
  trailing?: boolean;
  rows?: number;
  /** Inside a padded section: rows without their own side padding. */
  flush?: boolean;
}) {
  return (
    <output className="block">
      <span className="sr-only">{label}</span>
      {ROW_KEYS.slice(0, rows).map((key, index) => (
        <div
          className={cn(
            'flex w-full gap-3 border-border-subtle border-b',
            flush ? 'last:border-b-0' : 'px-5',
            lines === 1 ? 'items-center py-2.5' : 'items-start py-3',
          )}
          key={key}
        >
          {lead === 'avatar' ? <Skeleton className="size-8 shrink-0 rounded-lg" /> : null}
          {lead === 'icon' ? <Skeleton className="size-5 shrink-0 rounded" /> : null}
          {lead === 'check' ? <Skeleton className="mt-0.5 size-4 shrink-0 rounded" /> : null}
          <div className="min-w-0 flex-1">
            <Skeleton className={cn('h-3.5', TITLE_WIDTHS[index % TITLE_WIDTHS.length])} />
            {lines === 2 ? (
              <Skeleton className={cn('mt-2 h-3', LINE_WIDTHS[index % LINE_WIDTHS.length])} />
            ) : null}
          </div>
          {trailing ? <Skeleton className="h-3 w-12 shrink-0" /> : null}
        </div>
      ))}
    </output>
  );
}
