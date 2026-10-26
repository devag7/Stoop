import { cn } from '@sprintwire/ui';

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

const COLUMN_KEYS = ['a', 'b', 'c'] as const;
const CARD_KEYS = ['one', 'two', 'three'] as const;
const MESSAGE_KEYS = ['m1', 'm2', 'm3', 'm4'] as const;
const MESSAGE_WIDTHS = ['w-4/5', 'w-3/5', 'w-11/12'] as const;

/**
 * A card-shaped placeholder.
 *
 * Built from the card's own parts rather than one grey block of roughly the
 * right height: an identifier, a title of two lines, and a footer. A rectangle
 * tells you something is loading; this tells you what, and the layout does not
 * jump when the real card replaces it.
 */
function CardSkeleton() {
  return (
    <div className="rounded-lg border border-border-subtle bg-surface p-2.5 shadow-xs">
      <Skeleton className="h-2.5 w-10" />
      <Skeleton className="mt-2 h-3 w-full" />
      <Skeleton className="mt-1 h-3 w-2/3" />
      <div className="mt-2.5 flex items-center gap-2">
        <Skeleton className="h-2.5 w-12" />
        <Skeleton className="ml-auto size-5 rounded-full" />
      </div>
    </div>
  );
}

/**
 * Loading state for a conversation.
 *
 * Alternating widths and an avatar column, because a channel is read as a
 * ragged left-aligned stack — three identical bars read as a table.
 */
export function ChannelSkeleton() {
  return (
    <output className="block px-4 py-4">
      <span className="sr-only">Loading messages</span>
      <div className="flex flex-col gap-3">
        {MESSAGE_KEYS.map((key, index) => (
          <div key={key} className="flex gap-2.5">
            <Skeleton className="size-7 shrink-0 rounded-md" />
            <div className="min-w-0 flex-1">
              <Skeleton className="h-3 w-24" />
              <Skeleton className={cn('mt-1.5 h-3', MESSAGE_WIDTHS[index % 3])} />
            </div>
          </div>
        ))}
      </div>
    </output>
  );
}

/** Loading state for the project view, matched to the board's geometry. */
export function BoardSkeleton() {
  return (
    <output className="block px-4 pb-6">
      <span className="sr-only">Loading work items</span>
      <div className="flex items-start gap-4">
        {COLUMN_KEYS.map((column) => (
          <div key={column} className="flex w-72 shrink-0 flex-col gap-2">
            <Skeleton className="h-4 w-28" />
            <div className="flex flex-col gap-2 rounded-xl bg-sunken p-2">
              {CARD_KEYS.map((card) => (
                <CardSkeleton key={card} />
              ))}
            </div>
          </div>
        ))}
      </div>
    </output>
  );
}
