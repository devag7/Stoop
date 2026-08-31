# @sprintwire/ui — Design System

The visual foundation. Every surface in SprintWire — product UI, marketing pages, email, the docs site — resolves to the tokens defined here.

## The rule

**Components use semantic tokens. Never primitives.**

```tsx
// Correct — theme-aware, survives a palette change
<div className="bg-surface text-primary border border-border-subtle" />

// Wrong — will be unreadable in one of the two themes
<div className="bg-white text-[#0f1420] border-[#d9dee8]" />
```

Primitives are deliberately **not** exposed as Tailwind utilities. `bg-neutral-700` does not exist. A component physically cannot reach past the semantic layer, so this rule enforces itself rather than relying on review.

## Architecture

Three layers, each with one job:

| layer | example | who uses it |
| --- | --- | --- |
| **Primitive** | `--sw-neutral-700`, `--sw-accent-500` | the semantic layer only |
| **Semantic** | `--sw-bg-surface`, `--sw-text-primary` | every component |
| **Component** | `--sw-button-height-sm` | one component |

Primitives are raw palette steps with no meaning attached. Semantic tokens assign a *role* and resolve differently per theme. A component reads the role and never learns what colour it actually got — which is exactly why theming works.

## Color

**OKLCH**, not hex or HSL. It is perceptually uniform: a step from `500` to `600` is the same visual distance at every hue, and interpolating between two tokens never dips through grey the way HSL does.

**Neutrals are hue-biased** (250°, a cool slate) rather than sitting at zero chroma. Pure grey next to a warm accent reads as unconsidered; a neutral leaning away from the accent reads as chosen. This is the single change that most separates a designed interface from a defaulted one.

**The accent is copper** — a conductor against a schematic ground, carried over from the project's identity. It appears in exactly three places: primary actions, selection, and focus. Spending it anywhere else drains it.

**Status colour is not brand colour.** `success` / `warning` / `danger` / `info` live on their own hues and never borrow the accent. Severity must never be confused with emphasis.

**Domain colours are fixed** — the five workflow state groups and five priority levels have permanent hues, so a board is readable at a glance and a status means the same thing in every view.

## Theming

The viewer has **three** states, not two, and all three are handled:

| state | selector | who is in it |
| --- | --- | --- |
| system (default) | bare `:root` + `@media (prefers-color-scheme: dark)` | most people |
| explicit light | `[data-theme="light"]` | toggled |
| explicit dark | `[data-theme="dark"]` | toggled |

The media query is guarded as `:root:not([data-theme='light'])` so an explicit light choice beats a dark OS.

> **The one bug to never ship:** a colour whose *only* definition sits inside a `@media` or `[data-theme]` block. It will be invisible in the un-stamped default state, and the page will render one theme's text on the other theme's background. Only tokens go in those blocks — never a component rule.

Dark mode is not an inversion. Shadows nearly vanish (separation comes from raised surfaces instead — reusing light shadows is what makes dark UIs look muddy), and the accent lifts to a brighter step so it holds contrast on a dark ground.

## Typography

| role | face | used for |
| --- | --- | --- |
| Display | **Archivo** | headings, marketing |
| Body / UI | **IBM Plex Sans** | everything in-product |
| Mono | **IBM Plex Mono** | code, IDs, data, uppercase micro-labels |

The scale bottoms out at 11px and treats **14px as the product default** — dense enough for a work tool, where a 16px base wastes a third of every table row. Long-form reading surfaces step up to 16px.

`font-variant-numeric: tabular-nums` is on globally. In a product full of counts, dates, and estimates, proportional digits make columns visibly wobble.

## Spacing

A 4px grid, with a half-step at 2px for optical alignment between icons and text. Lay groups out with flex or grid and `gap` — not per-element margins, which collapse and double in ways that are tedious to debug.

## Accessibility

- **One focus ring, everywhere.** Never remove it without replacing it; keyboard users navigate by this and nothing else.
- All semantic text/background pairs meet **WCAG AA** (4.5:1 body, 3:1 large) in both themes.
- Colour is never the only signal. Status carries an icon or label; chart series differ by more than hue.
- `prefers-reduced-motion` is respected globally.

## Usage

```tsx
import { cn, color, stateColor } from '@sprintwire/ui';
import '@sprintwire/ui/styles';

// Classes for anything CSS can reach
<article className={cn('bg-surface rounded-lg shadow-sm p-4', className)} />

// Typed tokens for what it cannot — canvas, charts, inline SVG
<circle fill={stateColor('started')} />
```

## Provenance

Built from scratch on Tailwind v4. The visual direction was informed by studying how other work platforms structure their systems, but no code, configuration, or asset was copied from any of them — see [`NOTICE`](../../NOTICE). The token *architecture* here (three layers, semantic-only component access) is standard practice, documented in Adobe Spectrum, Salesforce Lightning, and Radix.
