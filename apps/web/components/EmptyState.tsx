import { cn } from '@sprintwire/ui';
import type { ReactNode } from 'react';

export interface EmptyStateProps {
  /** What is missing, stated as a fact rather than an apology. */
  title: string;
  /** What to do next. An empty state that only says "nothing here" wastes a screen. */
  description: string;
  action?: ReactNode;
  size?: 'sm' | 'md';
  className?: string;
}

export function EmptyState({
  title,
  description,
  action,
  size = 'md',
  className,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center rounded-lg border border-dashed border-border-default text-center',
        size === 'sm' ? 'gap-1 px-4 py-6' : 'gap-2 px-6 py-12',
        className,
      )}
    >
      <p className={cn('font-medium text-primary', size === 'sm' ? 'text-sm' : 'text-base')}>
        {title}
      </p>
      <p className={cn('max-w-prose text-secondary', size === 'sm' ? 'text-xs' : 'text-sm')}>
        {description}
      </p>
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}
