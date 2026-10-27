/**
 * Typed access to the design tokens.
 *
 * These resolve to `var(--stp-*)` references, never to literal colour values.
 * That is deliberate: a hex string copied into TypeScript is a value that
 * cannot follow the theme, and it will be wrong in one of the two themes the
 * moment anyone touches the palette.
 *
 * Use this where CSS classes cannot reach — canvas rendering, inline SVG
 * fills, a colour chosen at runtime. Everywhere else, use the Tailwind
 * classes the same tokens generate (`bg-surface`, `text-secondary`).
 */

export const SEMANTIC_COLORS = [
  'bg-canvas',
  'bg-surface',
  'bg-surface-raised',
  'bg-sunken',
  'bg-subtle',
  'bg-muted',
  'bg-hover',
  'bg-active',
  'bg-selected',
  'bg-chrome',
  'text-primary',
  'text-secondary',
  'text-tertiary',
  'text-disabled',
  'text-inverse',
  'text-link',
  'text-on-accent',
  'border-subtle',
  'border-default',
  'border-strong',
  'border-accent',
  'accent',
  'accent-hover',
  'accent-active',
  'accent-subtle',
  'brand',
  'presence',
  'badge',
  'success-fg',
  'success-bg',
  'success-border',
  'warning-fg',
  'warning-bg',
  'warning-border',
  'danger-fg',
  'danger-bg',
  'danger-border',
  'info-fg',
  'info-bg',
  'info-border',
] as const;

export type SemanticColor = (typeof SEMANTIC_COLORS)[number];

/** `color('accent')` → `var(--stp-accent)` */
export function color(name: SemanticColor): string {
  return `var(--stp-${name})`;
}
