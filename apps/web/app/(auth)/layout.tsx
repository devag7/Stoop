import type { ReactNode } from 'react';

/**
 * The shell around sign-in and sign-up.
 *
 * Deliberately plain. This is the first screen anyone sees on a fresh install,
 * and the job is to make one decision obvious, not to sell the product to
 * someone who has already installed it.
 */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-canvas px-4 py-12">
      <div className="flex w-full max-w-sm flex-col gap-8">
        <div className="flex flex-col items-center gap-2.5">
          <Mark />
          <p className="label-caps">Self-hosted work platform</p>
        </div>

        {children}
      </div>
    </div>
  );
}

function Mark() {
  return (
    <span className="flex items-center gap-2">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <title>SprintWire</title>
        <path
          d="M2 12h5l2.5-7 5 14L17 12h5"
          stroke="var(--sw-accent)"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span className="font-display font-bold text-lg text-primary tracking-tight">SprintWire</span>
    </span>
  );
}
