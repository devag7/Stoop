import { cn } from '@stoop/ui';

/** The landing pages' button styles, shared by server and client components. */
export function button(kind: 'primary' | 'secondary' | 'ghost', size: 'md' | 'lg' = 'md') {
  return cn(
    'inline-flex items-center justify-center gap-2 rounded-lg font-semibold transition-[background-color,transform] duration-fast ease-out active:scale-[0.98]',
    size === 'lg' ? 'h-12 px-6 text-md' : 'h-9 px-4 text-sm',
    kind === 'primary' && 'bg-accent text-on-accent shadow-xs hover:bg-accent-hover',
    kind === 'secondary' &&
      'border border-border-strong bg-surface text-primary shadow-xs hover:bg-hover',
    kind === 'ghost' && 'text-primary hover:bg-hover',
  );
}
