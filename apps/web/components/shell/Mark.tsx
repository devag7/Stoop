import { cn } from '@sprintwire/ui';

/**
 * The wordmark.
 *
 * A single trace crossing a schematic ground — the same figure the accent is
 * named for. Lives here rather than in the auth layout because the shell, the
 * sign-in screen and the workspace picker all need it, and three hand-copied
 * SVGs drift the first time the path changes.
 */
export function Mark({ size = 22, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={cn('shrink-0', className)}
    >
      <path
        d="M2 12h5l2.5-7 5 14L17 12h5"
        stroke="var(--sw-accent)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn('flex items-center gap-2', className)}>
      <Mark />
      <span className="font-display font-bold text-lg text-primary tracking-tight">SprintWire</span>
    </span>
  );
}
