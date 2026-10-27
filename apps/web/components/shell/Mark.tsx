import { cn } from '@stoop/ui';

/**
 * The Stoop mark: three front steps on a brick tile.
 *
 * A stoop is the set of steps in front of a city house where neighbours stop
 * and talk; the mark is those steps, drawn as one rising line. It is the only
 * hand-drawn shape in the product — every interface icon comes from Phosphor —
 * because a logo is a brand asset, not an icon. Lives here so the shell, the
 * auth screens, the workspace picker and the landing page share one path.
 */
export function Mark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={cn('shrink-0', className)}
      fill="none"
      height={size}
      viewBox="0 0 32 32"
      width={size}
    >
      <rect fill="var(--stp-brand)" height="32" rx="8" width="32" />
      <path
        d="M7 24h6v-5h6v-5h6V9"
        stroke="#fff"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="3"
      />
    </svg>
  );
}

/** The mark and the name together, for anywhere the product introduces itself. */
export function Wordmark({ className, size = 24 }: { className?: string; size?: number }) {
  return (
    <span className={cn('flex items-center gap-2', className)}>
      <Mark size={size} />
      <span className="font-brand font-bold text-primary text-xl tracking-tight">Stoop</span>
    </span>
  );
}
