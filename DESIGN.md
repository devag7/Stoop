# SprintWire — Design context

> The contract in `packages/ui/README.md` is authoritative. This file records what the
> tokens actually are, so a component can be written without grepping `tokens.css`.

## The rule

Components use **semantic tokens only**. Primitives are not exposed as Tailwind
utilities: `bg-neutral-700` does not exist and cannot be typed. There are **no `dark:`
variants** anywhere; tokens resolve per theme.

## Color

OKLCH throughout. Neutrals are hue-biased to 250° (cool slate) rather than zero
chroma, so they read as chosen next to the warm accent. Never `#000` or `#fff`.

**Strategy: Restrained.** Tinted neutrals plus one accent, well under 10% of surface.
This is deliberate and is not to be "amplified" — the accent is copper and appears in
exactly three places: primary actions, selection, focus.

Status hues (`success` / `warning` / `danger` / `info`) are their own, and never borrow
the accent. Severity must not read as emphasis. The five workflow state groups and five
priority levels have permanent fixed hues so a board is scannable at a glance.

### Semantic surfaces

`bg-canvas` · `bg-sunken` · `bg-surface` · `bg-surface-raised` · `bg-subtle` ·
`bg-muted` · `bg-hover` · `bg-active` · `bg-selected` · `bg-disabled` · `bg-overlay`

### Semantic text

`text-primary` · `text-secondary` · `text-tertiary` · `text-link` · `text-inverse` ·
`text-on-accent` · `text-disabled`

### Borders

`border-subtle` · `border-default` · `border-strong` · `border-accent`

## Theming

Three viewer states, all handled: system (bare `:root` + guarded
`prefers-color-scheme`), explicit light, explicit dark. The media query is guarded as
`:root:not([data-theme='light'])` so an explicit light choice beats a dark OS.

**The one bug never to ship:** a colour whose only definition sits inside a `@media` or
`[data-theme]` block. Only tokens go in those blocks, never a component rule.

Dark is not an inversion. Shadows nearly vanish and separation comes from raised
surfaces instead; the accent lifts a step to hold contrast.

## Typography

| role | face | used for |
|---|---|---|
| Display | Archivo | headings, marketing |
| Body / UI | IBM Plex Sans | everything in-product |
| Mono | IBM Plex Mono | code, IDs, data, uppercase micro-labels |

Scale: `text-2xs` (11px) → `text-4xl`. **14px is the product default.** Long-form
reading surfaces step to 16px. `font-variant-numeric: tabular-nums` is global, so
counts and dates do not wobble in columns.

## Spacing

4px grid, `--sw-space-0` … `--sw-space-24`, with a `0-5` half-step at 2px for optical
alignment between icons and text. Lay out with flex/grid `gap`, never per-element
margins.

## Elevation

Five steps exist and are theme-aware: `shadow-xs` `shadow-sm` `shadow-md` `shadow-lg`
`shadow-xl`. Dark mode defines its own, far heavier alpha values rather than reusing
the light ones (reusing them is what makes dark UIs look muddy).

**As of Phase 2 nothing in the product uses any of them.** Cards are a 1px border on a
flat ground with no resting shadow, no hover lift, no pressed state. Establishing that
language is Phase 3 work.

## Motion

Tokens exist and are unused: durations `instant` 50ms · `fast` 120ms · `normal` 180ms ·
`slow` 280ms. Easings `ease-out` `cubic-bezier(0.16, 1, 0.3, 1)` ·
`ease-in-out` · `ease-spring`.

`prefers-reduced-motion: reduce` is enforced globally in `globals.css` — transitions
and animations collapse to 0.01ms. Never animate layout properties.

Reserve `ease-spring` for deliberate arrival, not for general hover. Realtime changes
arriving from another person are the case that most needs motion: without it, a board
updating reads as a page refresh, which undoes the point of Phase 2.

## Radius

`radius-none` `sm` `md` `lg` `xl` `2xl` `full`.

## Accessibility

One focus ring everywhere, never removed without replacement. All semantic text and
background pairs meet WCAG AA in both themes (4.5:1 body, 3:1 large). Colour is never
the only signal.
