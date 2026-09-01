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
                <Skeleton key={card} className="h-20 w-full" />
              ))}
            </div>
          </div>
        ))}
      </div>
    </output>
  );
}
