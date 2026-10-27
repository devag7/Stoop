/**
 * Typed access to the design tokens.
 *
 * These resolve to `var(--stp-*)` references, never to literal colour values.
 * That is deliberate: a hex string copied into TypeScript is a value that
 * cannot follow the theme, and it will be wrong in one of the two themes the
 * moment anyone touches the palette.
 *
 * Use this where CSS classes cannot reach — canvas rendering, chart libraries,
 * inline SVG fills, dynamically chosen state colours.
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

export const STATE_COLORS = {
  backlog: 'state-backlog',
  unstarted: 'state-unstarted',
  started: 'state-started',
  completed: 'state-completed',
  cancelled: 'state-cancelled',
} as const;

export const PRIORITY_COLORS = {
  urgent: 'priority-urgent',
  high: 'priority-high',
  medium: 'priority-medium',
  low: 'priority-low',
  none: 'priority-none',
} as const;

/** `color('accent')` → `var(--stp-accent)` */
export function color(name: SemanticColor): string {
  return `var(--stp-${name})`;
}

/** Colour for a work item's workflow state group. */
export function stateColor(group: keyof typeof STATE_COLORS): string {
  return `var(--stp-${STATE_COLORS[group]})`;
}

/** Colour for a work item's priority. */
export function priorityColor(level: keyof typeof PRIORITY_COLORS): string {
  return `var(--stp-${PRIORITY_COLORS[level]})`;
}

/**
 * Categorical palette for charts.
 *
 * Ordered so that adjacent series stay distinguishable, and chosen to remain
 * separable for the most common forms of colour vision deficiency — hue alone
 * is never the only difference between two series in a Stoop chart.
 */
export const CHART_SERIES = [
  'var(--stp-accent-500)',
  'var(--stp-info-400)',
  'var(--stp-success-400)',
  'var(--stp-warning-400)',
  'var(--stp-danger-400)',
  'var(--stp-neutral-500)',
] as const;

export const SPACE_SCALE = [0, 1, 2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48, 64, 80, 96] as const;

export const DURATION = {
  instant: 50,
  fast: 120,
  normal: 180,
  slow: 280,
} as const;

export const Z_INDEX = {
  base: 0,
  raised: 10,
  sticky: 100,
  drawer: 200,
  overlay: 300,
  modal: 400,
  popover: 500,
  toast: 600,
  tooltip: 700,
} as const;
