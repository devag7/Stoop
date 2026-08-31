import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * Merge class names, with later Tailwind utilities beating earlier ones.
 *
 * Without this, `cn('p-2', 'p-4')` would emit both and let CSS source order
 * decide — which makes a component's `className` prop unreliable. With it, the
 * caller always wins, which is what a consumer expects.
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
