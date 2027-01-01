# apps/web: the design system in short

**`DESIGN.md` is the spec** (tokens in YAML, then colours, type, layout,
components, do's and don'ts, measured contrast). In short: a deep **brownstone**
frame (`#3a231e`, rail/top bar `#2a1915`), warm paper canvas, white reading
surface, **brick** `#b3401f` for the one action in a region, plain **blue**
`#1d5fa8` for links and focus, **Geist** for the product, **Bricolage
Grotesque** for the brand only, **Phosphor** for every icon (fill = active).
Layout follows Slack: 68px rail, 260px sidebar, 52px headers, 15/22 messages,
36px avatars, a floating hover toolbar, a 400px thread panel.

- Components use **semantic tokens only** (`bg-surface`, `text-secondary`,
  `border-border-subtle`, `bg-mention-bg`…). No hex in components, no
  `text-[13px]`, no `dark:` variants. The two dark blocks in `tokens.css` are
  generated from one list and must stay identical.
- Shared parts first: `IconButton` (label = name + tooltip), `Button`, `Avatar`
  (with `presence`), `EmptyState` (with `icon`), `Page`/`PageHeader`/`ROW`,
  `Menu` (icons + working letter shortcuts).
- The Stoop mark (`components/shell/Mark.tsx`, three steps on a brick tile) is
  the only hand-drawn SVG. Do not reproduce Slack's logo, wordmark or aubergine.
- Status is never colour alone. One focus ring. `prefers-reduced-motion` respected.
- Motion (DESIGN.md "Motion"):
  - tokens 120/180/280 ms; ease-out to enter, ease-in-out to move,
    spring only for small confirmations;
  - transform and opacity only (exceptions: the composer's height, and
    rows collapsing in Saved/Inbox);
  - nothing over 300 ms, and nothing present at first render moves;
  - no loops beyond the allowlist in `lib/motion.test.ts`;
  - hover-only effects stay under `pointer-fine:`.
- List screens: `listState(...queries)` gives loading / error / ready;
  render `ListSkeleton` (the final layout's shape), `LoadFailed` (says why,
  "Try again"), then the list or its `EmptyState`. Never `isLoading` alone:
  it is false on an error and the screen sticks on a skeleton.
- Popovers use `usePopover` (focus in, Escape, arrows, focus back to the
  opener); modals are a native `<dialog>` opened with `showModal()`.
  Capture a modal's opener in a `useState` initialiser: StrictMode runs
  effects twice, and the second run sees the page already inert.
- Phones: the page runs under the notch, so a new element that touches an
  edge pads itself with `env(safe-area-inset-*)`. A swipe target needs a
  `touch-action` that leaves its axis free (`touch-pan-y`), and so does
  every scroll container inside it (also `overflow-x-hidden`): a scroller
  hands panning back to the browser for everything in it, so the target's
  `touch-action` stops there, and Chrome claims the drag and cancels it. CI
  hit that on PR #15 while local runs never did; `letScrollSideways` in
  `mobile.spec.ts` reproduces it anywhere.
- Contrast: `text-*` tokens on their surfaces are measured by
  `lib/contrast.test.ts`; white text on red is `bg-danger-solid`, never
  `bg-danger`.
- e2e tests find controls by accessible name — keep names stable when restyling.
- Screenshots: `apps/web/scripts/capture-product-shots.mjs` regenerates the
  landing page's product pictures from the seeded app.
