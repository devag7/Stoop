# @stoop/ui — Design System

The visual foundation. Every surface in Stoop — product UI, marketing pages, email, the docs site — resolves to the tokens defined here.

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

Two layers, each with one job:

| layer | example | who uses it |
| --- | --- | --- |
| **Primitive** | `--stp-neutral-500`, `--stp-brick-600` | the semantic layer only |
| **Semantic** | `--stp-bg-surface`, `--stp-text-primary`, `--stp-accent` | every component |

Primitives are raw palette steps with no meaning attached. Semantic tokens assign a *role* and resolve differently per theme. A component reads the role and never learns what colour it actually got — which is exactly why theming works.

## The look

The full spec — every colour, size, radius and component, with measured contrast — is the repository's [`DESIGN.md`](../../DESIGN.md). In one line: a deep **brownstone** frame, a warm paper canvas, a white reading surface, **brick** for the one action in a region, a plain **blue** for links and focus, **Geist** for the product, **Bricolage Grotesque** for the brand, **Phosphor** for every icon.

## Theming

The viewer has **three** states, not two, and all three are handled:

| state | selector | who is in it |
| --- | --- | --- |
| system (default) | bare `:root` + `@media (prefers-color-scheme: dark)` | most people |
| explicit light | `[data-theme="light"]` | toggled |
| explicit dark | `[data-theme="dark"]` | toggled |

The media query is guarded as `:root:not([data-theme='light'])` so an explicit light choice beats a dark OS.

> **The one bug to never ship:** a colour whose *only* definition sits inside a `@media` or `[data-theme]` block. It will be invisible in the un-stamped default state, and the page will render one theme's text on the other theme's background. Only tokens go in those blocks — never a component rule.

Dark mode is not an inversion. Shadows nearly vanish (separation comes from raised surfaces instead — reusing light shadows is what makes dark UIs look muddy), and the content plane stays lighter than the frame, as in light mode. The two dark blocks in `tokens.css` must stay identical.

## Typography and spacing

Geist (sans and mono) and Bricolage Grotesque, all self-hosted. The type scale runs 11/12/13/14/15/16/18/22/28/36/48/64px; `text-message` (15px on a 22px line) is the chat body. Spacing is a 4px grid. See DESIGN.md for the hierarchy.

## Accessibility

- **One focus ring, everywhere.** Never remove it without replacing it; keyboard users navigate by this and nothing else.
- All semantic text/background pairs meet **WCAG AA** (4.5:1 body, 3:1 large) in both themes.
- Colour is never the only signal. Status carries an icon or label; chart series differ by more than hue.
- `prefers-reduced-motion` is respected globally.

## Usage

```tsx
import { cn, color } from '@stoop/ui';
import '@stoop/ui/styles';

// Classes for anything CSS can reach
<article className={cn('bg-surface rounded-lg shadow-sm p-4', className)} />

// Typed tokens for what it cannot — canvas, inline SVG
<circle fill={color('accent')} />
```

## Provenance

Built from scratch on Tailwind v4. The visual direction was informed by studying how other work platforms structure their systems, but no code, configuration, or asset was copied from any of them — see [`NOTICE`](../../NOTICE). The token *architecture* here (three layers, semantic-only component access) is standard practice, documented in Adobe Spectrum, Salesforce Lightning, and Radix.
