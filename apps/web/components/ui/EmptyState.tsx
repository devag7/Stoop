import { cn } from '@stoop/ui';
import type { ReactNode } from 'react';

export interface EmptyStateProps {
  /** What is missing, stated as a fact rather than an apology. */
  title: string;
  /** What to do next. An empty state that only says "nothing here" wastes a screen. */
  description: string;
  action?: ReactNode;
  /** A Phosphor icon at 24px. Shown on a soft tile above the title. */
  icon?: ReactNode;
  size?: 'sm' | 'md';
  className?: string;
}

export function EmptyState({
  title,
  description,
  action,
  icon,
  size = 'md',
  className,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center text-center',
        size === 'sm' ? 'gap-1 px-4 py-6' : 'gap-2 px-6 py-14',
        className,
      )}
    >
      {icon ? (
        <span
          aria-hidden="true"
          className={cn(
            'mb-2 flex items-center justify-center rounded-xl bg-accent-subtle text-accent-subtle-text',
            size === 'sm' ? 'size-10' : 'size-12',
          )}
        >
          {icon}
        </span>
      ) : null}
      <p className={cn('font-semibold text-primary', size === 'sm' ? 'text-sm' : 'text-md')}>
        {title}
      </p>
      <p className={cn('max-w-prose text-secondary', size === 'sm' ? 'text-xs' : 'text-sm')}>
        {description}
      </p>
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}
