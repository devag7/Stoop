import { cn } from '@stoop/ui';

/**
 * A placeholder shaped like the thing it is standing in for.
 *
 * The pulse is a plain opacity animation, which `prefers-reduced-motion`
 * flattens globally in `globals.css` — the block still reads as a placeholder
 * without it, so nothing is lost.
 */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn('animate-pulse rounded-md bg-muted', className)} />;
}

const MESSAGE_KEYS = ['m1', 'm2', 'm3', 'm4'] as const;
const MESSAGE_WIDTHS = ['w-4/5', 'w-3/5', 'w-11/12'] as const;

/**
 * Loading state for a conversation.
 *
 * Alternating widths and an avatar column, because a channel is read as a
 * ragged left-aligned stack — three identical bars read as a table.
 */
export function ChannelSkeleton() {
  return (
    <output className="block px-5 py-5">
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
