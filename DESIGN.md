---
version: 1.0
name: Stoop
description: >-
  A warm, dense team-chat interface. A deep brownstone frame holds a white
  reading surface; brick is the one colour that means "do this"; a plain blue
  means "go there". Geist sets everything inside the product at chat density
  (15px messages on a 22px line); Bricolage Grotesque speaks for the brand on
  the landing page and the wordmark only. Icons are Phosphor, regular when idle
  and filled when active. Layout follows the shape people already know from
  Slack: a rail, a sidebar, a conversation, a thread.

colors:
  # Light theme. Every value below is a CSS variable in
  # packages/ui/src/styles/tokens.css (--stp-*), exposed to Tailwind as the
  # class named in brackets.
  canvas: "#faf7f2"              # [bg-canvas] page behind everything
  surface: "#ffffff"             # [bg-surface] the reading surface
  surface-raised: "#ffffff"      # [bg-surface-raised] menus, popovers
  sunken: "#f7f3ee"              # [bg-sunken] wells, toolbars, chips
  hover: "#f6f2ec"               # [bg-hover]
  active: "#ece6dd"              # [bg-active]
  selected: "#fdf0e9"            # [bg-selected]
  muted: "#efe9e2"               # [bg-muted] skeletons
  chrome: "#3a231e"              # [bg-chrome] sidebar
  rail: "#2a1915"                # [bg-rail] outer rail
  topbar: "#2a1915"              # [bg-topbar]
  chrome-selected: "#b3401f"     # [bg-chrome-selected] the row you are on
  chrome-hover: "rgb(255 255 255 / 0.08)"
  chrome-active: "rgb(255 255 255 / 0.14)"
  text-primary: "#1f1a17"
  text-secondary: "#5e5550"
  text-tertiary: "#74695f"
  text-link: "#1d5fa8"
  on-chrome: "#ffffff"
  on-chrome-muted: "#d9c5bd"
  on-chrome-faint: "#b79e94"
  border-subtle: "#ece6df"
  border-default: "#e0d8cf"
  border-strong: "#c3b8ad"
  accent: "#b3401f"              # brick — primary actions
  accent-hover: "#9e3618"
  accent-active: "#8a2f15"
  accent-subtle: "#fbeae3"
  accent-subtle-text: "#8a2f15"
  focus-ring: "#1d5fa8"
  badge: "#d3311f"               # unread mentions
  presence: "#2e9e5b"            # online dot
  brand: "#b3401f"               # the mark's tile
  mention-bg: "#e8f0fa"
  mention-fg: "#1d5fa8"
  mention-self-bg: "#fdecb8"
  mention-self-fg: "#6b4a00"
  mention-row: "#fff8e6"
  tooltip: "#1f1a17"
  on-tooltip: "#ffffff"

colors-dark:
  canvas: "#141110"
  surface: "#1c1816"
  surface-raised: "#24201d"
  sunken: "#181412"
  hover: "#26211e"
  active: "#2f2925"
  selected: "#33221c"
  chrome: "#1a1513"
  rail: "#120e0d"
  topbar: "#120e0d"
  chrome-selected: "#b84724"
  text-primary: "#e8e1dc"
  text-secondary: "#b9aea7"
  text-tertiary: "#94897f"
  text-link: "#6ca8f0"
  on-chrome-muted: "#c9bab2"
  on-chrome-faint: "#9c8d85"
  border-subtle: "#2a2421"
  border-default: "#362f2b"
  border-strong: "#4a413c"
  accent: "#b84724"
  accent-hover: "#bf4a26"
  accent-subtle: "#3a221a"
  accent-subtle-text: "#f0a07f"
  focus-ring: "#6ca8f0"
  badge: "#d63a2c"
  presence: "#3fbf75"
  brand: "#e07a55"
  mention-bg: "#1d2d42"
  mention-fg: "#8dbcf5"
  mention-self-bg: "#4a3a12"
  mention-self-fg: "#f5d27a"
  mention-row: "#2a2316"
  tooltip: "#f2ece6"
  on-tooltip: "#1f1a17"

typography:
  ui:
    fontFamily: "Geist, ui-sans-serif, system-ui, -apple-system, sans-serif"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.4
  message:
    fontFamily: "{typography.ui.fontFamily}"
    fontSize: 15px
    fontWeight: 400
    lineHeight: 22px            # 1.4667
  message-author:
    fontFamily: "{typography.ui.fontFamily}"
    fontSize: 15px
    fontWeight: 700
    lineHeight: 22px
  sidebar-row:
    fontFamily: "{typography.ui.fontFamily}"
    fontSize: 15px
    fontWeight: 400              # 700 when unread
    lineHeight: 28px
  header-title:
    fontFamily: "{typography.ui.fontFamily}"
    fontSize: 18px
    fontWeight: 700
    letterSpacing: -0.015em
  page-intro:
    fontFamily: "{typography.ui.fontFamily}"
    fontSize: 28px
    fontWeight: 700
    letterSpacing: -0.015em
  timestamp:
    fontFamily: "{typography.ui.fontFamily}"
    fontSize: 12px
    fontWeight: 400
  caption:
    fontFamily: "{typography.ui.fontFamily}"
    fontSize: 13px
    fontWeight: 400
  micro:
    fontFamily: "{typography.ui.fontFamily}"
    fontSize: 11px
    fontWeight: 600              # badges and the rail labels only
  code:
    fontFamily: "Geist Mono, ui-monospace, SFMono-Regular, Menlo, monospace"
    fontSize: 12.5px
    fontWeight: 400
  brand-hero:
    fontFamily: "Bricolage Grotesque Variable, Geist, sans-serif"
    fontSize: 64px
    fontWeight: 700
    lineHeight: 1.02
    letterSpacing: -0.035em
  brand-display:
    fontFamily: "{typography.brand-hero.fontFamily}"
    fontSize: 48px
    fontWeight: 700
    lineHeight: 1.05
    letterSpacing: -0.035em
  brand-title:
    fontFamily: "{typography.brand-hero.fontFamily}"
    fontSize: 28px
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: -0.02em
  marketing-body:
    fontFamily: "{typography.ui.fontFamily}"
    fontSize: 18px
    fontWeight: 400
    lineHeight: 1.6

rounded:
  sm: 4px      # chips, mention pills
  md: 6px      # rows, icon buttons
  lg: 8px      # avatars (36px), inputs, buttons
  xl: 12px     # the composer, menus, popovers, cards
  2xl: 16px    # dialogs, marketing tiles, the big avatar
  full: 9999px # reaction pills, presence dots, filter chips

spacing:
  base: 4px
  row-x: 20px          # content gutter in every list and the timeline
  rail: 68px
  sidebar: 260px
  header: 52px
  topbar: 44px
  thread-panel: 400px  # 440px from xl
  avatar: 36px
  icon-button: 32px

components:
  rail-item:
    size: 52px wide, 36px icon tile, 11px semibold label
    idle: "{colors.on-chrome-muted}, regular icon"
    active: "{colors.on-chrome}, filled icon on {colors.chrome-active}"
  sidebar-row:
    height: 28px
    padding: 0 10px
    rounded: "{rounded.md}"
    typography: "{typography.sidebar-row}"
    idle: "{colors.on-chrome-muted}"
    unread: "{colors.on-chrome} at 700"
    active: "{colors.chrome-selected} fill, {colors.on-chrome}"
  channel-header:
    height: "{spacing.header}"
    content: "# or lock · name (18/700) · topic · member stack + count · Huddle pill · star · bell · ⋯"
  view-tabs:
    height: 40px
    active: 2px brick underline, filled icon
  message-row:
    padding: 8px 20px 4px (first of a run), 2px 20px (follow-ups)
    gutter: 36px avatar, or the time on hover for a follow-up
    hover: "{colors.hover}"
    mentions-you: "{colors.mention-row}"
  hover-toolbar:
    position: 16px above the row's top edge, 20px from the right
    buttons: 32px — your favourite reaction, any emoji, reply in thread, save, ⋯ (the rest)
    surface: "{colors.surface-raised}, {rounded.lg}, shadow-md"
  reaction-pill:
    height: 24px
    emoji: 16px
    idle: "{colors.sunken}, {colors.border-subtle}"
    yours: "{colors.mention-bg}, {colors.border-accent}, {colors.mention-fg}"
    trailing: a + pill, shown on hover
  thread-summary:
    content: up to three reply avatars (24px) · "N replies" in link blue · "Last reply 2 hours ago" → "View thread ›" on hover
  composer:
    rounded: "{rounded.xl}"
    border: "{colors.border-strong}; focus {colors.focus-ring} with a 3px {colors.mention-bg} halo"
    top: formatting bar on {colors.sunken} — bold, italic, strike, link | numbered, bulleted, quote | code, code block
    bottom: attach (+) | emoji · @ · / … send (brick when there is something to send) ▾ schedule
  icon-button:
    size: 32px
    tooltip: "{colors.tooltip}, appears after 300ms on hover, at once on focus"
  button-primary:
    background: "{colors.accent}"
    text: "{colors.on-accent}, 600"
    height: 32px (sm) / 40px (md)
    rounded: "{rounded.lg}"
  avatar:
    sizes: 20, 24, 28, 36, 48, 72
    presence: filled green dot (active) or hollow ring (away), ringed in the colour behind it
  page-header:
    height: "{spacing.header}"
    content: icon (20) · title (18/700) · subtitle · actions; optional chip row
  list-row:
    padding: 12px 20px
    divider: 1px {colors.border-subtle}
    hover: "{colors.hover}"
  empty-state:
    icon: 24px on a 48px {colors.accent-subtle} tile
    title: 16/600, description 13px secondary
  mark:
    shape: three steps as one rising white line on a {colors.brand} tile, 8/32 corner radius
---

## Overview

Stoop is where a team stops to talk, and the interface is built around that one
activity. People read far more than they write, so the reading surface is plain
white and everything around it is quieter: a warm paper canvas, a brownstone
frame, small tertiary timestamps. The frame stays dark in both themes because it
is furniture; the conversation is what changes.

The layout is deliberately the one people already know. Slack taught a decade of
teams where things are — sections on a rail, channels in a sidebar, the
conversation in the middle, a thread on the right — and a cheaper, open
alternative wins nothing by making people relearn it. What Stoop changes is the
voice: warmer colour, a typeface with more character than Lato, and a brick
accent that is ours.

**Key characteristics:**
- Two tiers of navigation on the brownstone frame: a 68px rail of sections and a 260px sidebar of places.
- One accent, brick, for the primary action in a region. Links and focus are a separate plain blue so a link never looks like a button.
- Chat density: 15px messages on a 22px line, a 36px avatar, follow-ups grouped under one name within five minutes.
- Hover reveals, it never covers: the message toolbar floats above the row, not over the text.
- Phosphor icons everywhere, regular when idle, filled when active.
- Light and dark are both first-class. Every colour is a token and every pair in this document is checked for contrast.

## Colors

### Brand and action
- **Brick** (`{colors.accent}` #b3401f): primary buttons, the send button when there is something to send, the selected sidebar row, the active tab underline, the mark. One per region. White text on it measures 5.7:1.
- **Link blue** (`{colors.text-link}` #1d5fa8): links, mention pills of other people, the focus ring, your own reaction pills. Never on a button fill.
- **Badge red** (`{colors.badge}` #d3311f): counts of things addressed to you — mentions and DMs. Never decoration.
- **Presence green** (`{colors.presence}` #2e9e5b): the online dot. "Away" is a hollow ring, so presence never rests on colour alone.

### Surfaces
- **Canvas** #faf7f2 behind everything; **surface** #ffffff for what you read; **sunken** #f7f3ee for wells, the composer's formatting bar and reaction pills.
- **Chrome** #3a231e (the sidebar), **rail and top bar** #2a1915, one step darker. Two navigation tiers painted the same colour read as one tier with a gutter.
- Dark theme moves the same arrangement down the ramp rather than inverting it: the content plane (#1c1816) stays lighter than the frame (#1a1513, #120e0d).

### Mentions
- Someone else: blue pill (`{colors.mention-bg}` / `{colors.mention-fg}`).
- You (and @here, @channel, @everyone): warm pill (`{colors.mention-self-bg}`), and the whole row gets `{colors.mention-row}` so a mention of you is findable while scrolling.

### Contrast (WCAG 2.2, measured)

| Theme | Pair | Ratio |
|---|---|---|
| Light | text-primary on surface | 17.2:1 |
| Light | text-secondary on surface | 7.3:1 |
| Light | text-tertiary on surface | 5.3:1 |
| Light | text-tertiary on sunken | 4.8:1 |
| Light | text-link on surface | 6.5:1 |
| Light | on-accent on accent | 5.7:1 |
| Light | on-chrome-muted on chrome | 8.8:1 |
| Light | on-chrome-faint on chrome | 5.8:1 |
| Light | white on badge | 5.0:1 |
| Light | mention on mention-bg | 5.6:1 |
| Light | mention-self on mention-self-bg | 6.9:1 |
| Light | danger on danger-bg | 4.7:1 |
| Both | white on danger-solid | 5.6:1 |
| Dark | text-primary on surface | 13.6:1 |
| Dark | text-secondary on surface | 8.1:1 |
| Dark | text-tertiary on surface | 5.2:1 |
| Dark | text-link on surface | 7.1:1 |
| Dark | on-accent on accent | 5.3:1 |
| Dark | on-accent on accent-hover | 5.0:1 |
| Dark | on-chrome-faint on chrome | 5.7:1 |
| Dark | white on badge | 4.7:1 |
| Dark | mention-self on mention-self-bg | 7.5:1 |

Every text pair passes AA (4.5:1). `apps/web/lib/contrast.test.ts` measures these pairs and more (every text token on every surface it is used on, in both themes, `oklch()` palette steps included) from `tokens.css` itself, so a token change that drops a pair below 4.5:1 fails the unit tests. It found three, fixed Dec 11:
- the dark brick hover behind white (4.35:1);
- light danger text on its tint (4.34:1);
- white on the dark theme's filled red (2.88:1). Filled red controls now use `danger-solid`, never the `danger` text colour.

### No gradients, no purple
Atmosphere comes from the warm neutrals and the brownstone frame, not from a
gradient. No violet or purple anywhere: it reads as "generic AI product" and as
Slack's aubergine, and Stoop is neither.

## Typography

### Families
- **Geist** (variable, self-hosted from the `geist` package): everything inside the product. Neutral and compact at 13–15px, with real 500 and 600 weights.
- **Geist Mono**: code, IDs, keyboard hints.
- **Bricolage Grotesque** (variable, from Fontsource): the brand voice. The landing page's headlines, the auth panel's line, the wordmark. Never inside a conversation.

All three are served from the app's own origin. No request goes to a font CDN at build time or at run time, so an offline build works and a self-hosted install tells nobody who visits it.

### Hierarchy

| Token | Size / line | Weight | Use |
|---|---|---|---|
| `{typography.message}` | 15 / 22 | 400 | Message bodies |
| `{typography.message-author}` | 15 / 22 | 700 | The name over a run of messages |
| `{typography.sidebar-row}` | 15 / 28 | 400, 700 unread | Channel and DM rows |
| `{typography.header-title}` | 18 | 700 | Channel name, page title |
| `{typography.page-intro}` | 28 | 700 | "#general" at the top of a channel |
| `{typography.ui}` | 14 | 400 | Default UI text |
| `{typography.caption}` | 13 | 400 | Menus, secondary lines, chips |
| `{typography.timestamp}` | 12 | 400 | Times, "edited", hints |
| `{typography.micro}` | 11 | 600 | Badges, rail labels — nothing else |
| `{typography.brand-hero}` | 64 / 1.02 | 700, −0.035em | Landing hero |
| `{typography.brand-display}` | 48 / 1.05 | 700 | Landing section heads, auth panel |
| `{typography.marketing-body}` | 18 / 1.6 | 400 | Landing paragraphs |

### Principles
- **15px is the message size.** 14 reads cramped across a long thread; 16 wastes a third of a line.
- **Names are bold, times are small.** The author is the anchor of a run; the time is supporting detail.
- **No arbitrary pixel sizes in components.** Use the scale (`text-xs`, `text-sm`, `text-base`, `text-message`, `text-md`, `text-lg`…). If a size is missing, add a token.
- **Tight tracking only on display sizes.** −0.015em on 18px titles, −0.035em on brand headlines, never on body text.
- **Tabular figures by default**, so counts and times do not wobble.

## Layout

### The frame (desktop)

```
┌──────────────────────── top bar 44 (search, back/forward) ────────────────────────┐
│ rail │ sidebar 260        │ header 52: # name · topic      members · Huddle ⋯ │ thread │
│  68  │ Threads, Mentions… │ tabs 40: Messages · Pins | bookmarks           │  400   │
│      │ ▾ Channels         │                                                │        │
│      │ ▾ Direct messages  │ timeline (rows, 20px gutter)                   │        │
│      │ Overview, People…  │ composer                                       │        │
└──────┴────────────────────┴────────────────────────────────────────────────┴────────┘
```

- Below `md` (768px) the rail and the sidebar leave the layout and become a drawer behind the top bar's menu button. The thread panel covers the conversation instead of sitting beside it.
- Every page inside a workspace — Threads, Saved, Documents, Settings — uses the same 52px header bar as a channel (`components/ui/Page.tsx`). No centred "document" columns with an eyebrow over a big title.

### Spacing
- 4px base. Rows and the timeline share a 20px horizontal gutter so text lines up from the header down.
- A run of messages: 8px above the first, 2px between follow-ups. A new day gets a sticky date pill.
- Settings forms sit in a left-aligned column up to 768px wide, sections 32px apart.

## Elevation & Depth

| Level | Treatment | Use |
|---|---|---|
| Flat | none | The frame, the timeline, list rows |
| Hairline | 1px `{colors.border-subtle}` | Headers, dividers, rows |
| Raised | `shadow-xs` | Buttons, the composer, the date pill |
| Floating | `shadow-md` | The message hover toolbar, tooltips |
| Overlay | `shadow-lg` / `shadow-xl` | Menus, popovers, dialogs, the mobile drawer |

Shadows are warm-tinted (rgb 58 35 30) in light and plain black in dark, where separation comes mostly from the raised surface colour.

## Motion

Motion is used to show what happened, and for nothing else. The rules:

- Every action gets a response within 100 ms, even if it is only the button pressing in.
- Something moves only when it arrives or changes.
- Nothing loops unless it means "still working".

| Token | Value | Use |
|---|---|---|
| `duration-instant` | 50ms | Colour changes under the pointer |
| `duration-fast` | 120ms | Fades, the toolbar, Cmd K opening, toasts leaving, the composer growing |
| `duration-normal` | 180ms | Messages arriving, reactions popping, rows collapsing |
| `duration-slow` | 280ms | The thread panel sliding in, landing sections revealing |
| `ease-out` `(0.16, 1, 0.3, 1)` | | Anything entering or leaving |
| `ease-in-out` `(0.65, 0, 0.35, 1)` | | Anything moving from one place to another (the Cmd K highlight, toasts restacking) |
| `ease-spring` `(0.34, 1.56, 0.64, 1)` | | Only for small, happy confirmations: a reaction, a badge appearing, a toast arriving |

Motion for React (`motion/react`) reads the same values from `apps/web/lib/motion.ts`. `lib/motion.test.ts` fails if those numbers drift from `tokens.css`.

**What moves**
- A message someone sends while you watch fades in and rises 4px. Your own message settles in place, so the "Sending…" row doesn't jump.
- If you have scrolled up to read history, a new message from someone else doesn't pull you down. A "Jump to latest" pill says how many are waiting.
- On the desktop, the hover toolbar appears after 60 ms, fading in and rising 4px. The short delay stops it flickering as the pointer crosses the timeline. On touch it is docked and doesn't move.
- Reactions: a new chip pops in, the glyph pops when the count changes, and the count rolls.
- The thread panel slides in 32px and fades. The conversation's width changes at once.
- Sidebar and rail badges pop once when they appear and never pulse. Switching channels fades only the conversation.
- Cmd K scales in from 0.98. The highlight slides between rows.
- Toasts spring up from 8px and restack smoothly.
- Done items in Saved and Inbox collapse away.
- Skeletons shimmer, and match the layout they stand in for (the message skeleton sits at the bottom, like the list).
- The typing line has three dots, 150 ms apart.
- On the landing page only, the hero screenshot drifts slowly as you scroll (CSS scroll-driven, no JavaScript). Sections below the fold fade up once. Without JavaScript everything is simply there.

**Rules**
- Animate `transform` and `opacity` only. There are two exceptions, both because the alternative jumps:
  - the composer's height;
  - a row collapsing in Saved and Inbox.
- Nothing longer than 300 ms. `lib/motion.test.ts` rejects longer durations.
- What is there at first render does not move. That covers opening a channel, loading older messages, and a badge that was already there.
- No looping animation, except: the skeleton shimmer, the typing dots, spinners, and the huddle's speaking pulse. That list is enforced by `lib/motion.test.ts`.
- `prefers-reduced-motion: reduce` turns all of it off: the CSS block in `globals.css` and `MotionConfig reducedMotion="user"`. Everything still appears in its final place.
- Motion never changes an accessible name or the DOM order. The e2e suite finds controls by name.

## Shapes

| Token | Value | Use |
|---|---|---|
| `{rounded.sm}` | 4px | Mention pills, small chips |
| `{rounded.md}` | 6px | Sidebar rows, icon buttons, menu items |
| `{rounded.lg}` | 8px | 36px avatars, buttons, inputs |
| `{rounded.xl}` | 12px | The composer, menus, popovers, the hover toolbar's buttons' group |
| `{rounded.2xl}` | 16px | Dialogs, 72px avatars, marketing tiles |
| `{rounded.full}` | pill | Reaction pills, filter chips, presence dots, the date pill |

Avatars are rounded squares, not circles: a column of circles reads as decoration, a column of rounded squares reads as a list of people.

## Components

### Navigation
**`rail-item`** — a 52px column: 36px icon tile and an 11px semibold label. Active: filled icon on `{colors.chrome-active}`, white label. A red badge (18px) sits on the tile's top-right.

**`sidebar-row`** — 28px, 15px text. Leading glyph: `#` for a channel, a lock for a private one, a 20px avatar with presence for a DM. Unread is bold white; the row you are on is filled brick. "Add channels" and "Invite people" end their sections.

### Conversation
**`channel-header`** — 52px. `#`/lock and the name at 18/700, then the topic (hidden when a thread is open). Right side: who is here, the member stack with count, a "Huddle" pill, star, bell, ⋯.

**`view-tabs`** — Messages and Pins, then the channel's bookmarks and "Add a link". The active tab has a 2px brick underline and a filled icon.

**`message-row`** — see the YAML. The whole row highlights on hover, per message, not per run. Follow-ups show their time in the avatar gutter on hover.

**`hover-toolbar`** — 32px icon buttons with tooltips, floating 16px above the row. Four actions and a ⋯: the reaction this person uses most, any emoji, reply in thread, save. The ⋯ holds everything else under the same names: their next two quick reactions, mark unread, remind, copy link, pin, edit, delete.

**`reaction-pill`**, **`thread-summary`** — see the YAML. A thread summary always names how many replies, and shows who and when once the API returns it.

**`composer`** — see the YAML. Enter sends, Shift+Enter breaks the line, ⌘B/⌘I format, Up edits your last message. The send button is brick only when there is something to send.

### Shared
**`icon-button`** (`components/ui/IconButton.tsx`) — its label is both the accessible name and the tooltip, so an icon never ships without a name.

**`menu`** (`components/ui/Menu.tsx`) — 12px radius, 16px leading icons, a quiet right-aligned shortcut letter that works: pressing it while the menu is open runs the item.

**`empty-state`** — an icon on a soft brick tile, a one-line title stating the fact, and a description saying what to do next.

**`mark`** (`components/shell/Mark.tsx`) — three steps as one rising line on a brick tile. The only hand-drawn SVG in the product.

### Landing
Hero with a real product screenshot (captured from the seeded app by Playwright, light and dark), a price strip against Slack, feature sections that alternate text and screenshot, a pricing teaser from `packages/shared/src/plans.ts`, FAQ, and a footer with the legal pages Razorpay requires. Bricolage for headlines, Geist for everything else, brick for the one call to action per section.

## Do's and Don'ts

### Do
- Use semantic tokens only (`bg-surface`, `text-secondary`, `border-border-subtle`…). One class works in both themes.
- Use Phosphor for every icon; `weight="fill"` for the active state.
- Give every icon-only control a name through `IconButton`'s `label`.
- Keep the accessible names of controls stable when restyling — the e2e suite finds them by name.
- Let brick mean "the action here". If two things in one region are brick, one of them is wrong.
- Put a real screenshot where the landing page shows the product.

### Don't
- Don't write hex values, `dark:` variants or `text-[13px]`-style sizes in components.
- Don't hand-draw icons, or use characters (×, +, •, B) as icons.
- Don't use purple or violet, gradients, or a second accent.
- Don't centre an app page like a document, or put an eyebrow over a page title.
- Don't cover message text with controls.
- Don't use colour alone for state: presence has a filled/hollow difference, unread is bold, the active tab has an underline.
- Don't reproduce Slack's logo, wordmark or aubergine.

## Responsive Behavior

| Width | Changes |
|---|---|
| < 640px (phone) | Drawer navigation; header keeps name, members count, Huddle icon, ⋯; formatting bar hidden (the action row stays); thread panel full-screen |
| 640–767px | Star and mute return to the header; Huddle gets its label |
| 768–1023px | Rail and sidebar in the layout; topic hidden |
| ≥ 1024px | Topic shown; who-is-here avatars shown |
| ≥ 1280px | Thread panel 440px |

Touch targets are at least 40px on a touch screen (`pointer-coarse:`; reaction chips 32px) and 44px on the landing page. Desktop density is unchanged. Hover-only controls (the message toolbar) are reachable by keyboard focus too, and by a tap on touch.

On a phone the page runs under the notch and the home indicator (`viewport-fit=cover`), so the frame's colour reaches the edges. Anything that touches an edge pads itself with `env(safe-area-inset-*)`. Notifications drop in under the top bar there, clear of the composer.

Panels that slide in can be swiped back the way they came: the drawer to the left, the thread to the right, the file preview down (sideways moves between files). The panel follows the finger, a short drag springs back, and a drag that starts in a text field or on media is left alone. Every gesture has a button too (Close, the scrim, Back).

## Iteration Guide

1. Change a token in `packages/ui/src/styles/tokens.css` (the dark blocks are generated identically — keep them so), then update the YAML above and re-run the contrast table.
2. New component: reach for `IconButton`, `Button`, `Avatar`, `EmptyState`, `PageHeader`/`ROW` and `Menu` before writing markup.
3. Screenshot every changed screen in light and dark, at 1440px and 390px, and compare with the previous screenshots before calling it done.
4. Run `pnpm lint`, `pnpm typecheck`, the unit tests and the e2e suite; the e2e suite is what proves names and flows still work.

## Known Gaps

- The composer is a markdown textarea with a formatting bar, not a rich (WYSIWYG) editor. Tiptap is already in the app for documents; moving the composer to it is a separate step because drafts, mentions and the e2e tests depend on the textarea.
- No Files tab yet: there is no procedure listing a channel's files.
- "Also send to #channel" from a thread is not built (the API has no field for it).
- The thread panel is a fixed width, not resizable.
- Sidebar presence fills in once a channel or document view has announced presence; the Home page does not announce.
- Huddle state is not shown in the sidebar.
- Custom emoji, link unfurls and profile hover cards do not exist.
