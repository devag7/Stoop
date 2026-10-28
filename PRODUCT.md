# Stoop: product context

> A short version of `docs/PROJECT.md` (the spec) and `DESIGN.md` (the design
> system), so design work starts from the same premises. Those two files win.

register: product

## Product purpose

Open-source team chat: a cheaper Slack that a team can also run on its own server
for free. Channels, threads, DMs, huddles, shared docs, saved messages and an AI
assistant that can act in the workspace, with Claude able to operate it over MCP.

**The differentiator is not "Slack, but open source."** It is three things at once:
the price (Pro $4 against Slack Pro's $8.75 per person per month), a self-hosted
edition with every feature and no seat limits, and an assistant with real but
confirmed authority. A write proposed by the assistant waits for a person to
approve that exact change.

Positioning line: **team chat, without the Slack bill.**

## Users

Teams of 5 to 200 paying for Slack who use a small part of it every day, and
teams that want their messages on their own server. Some are technical enough to
run four containers; the hosted edition is for everyone else. They are switching
*from* a tool with an excellent interface, so a merely correct interface loses.

## The scene

Someone on a laptop or a 27-inch monitor, all day, with Stoop open beside their
real work. They scan channels, answer a thread, jump into a call, and go back.
Density and instant legibility beat decoration. It must be quiet enough to live
behind other thoughts, and fast enough that nobody notices it.

## Tone

Warm, plain, unhurried. Technical without jargon. The product says what it did
and why it is safe. Copy never sells inside the app; the marketing pages may sell,
but only with true numbers.

## Anti-references

- **Not a copy of Slack's brand.** No aubergine, no Slack logo or wordmark. Stoop
  has its own look: brownstone and brick (see `DESIGN.md`).
- **Not enterprise-compliance software.** No certification theatre in the UI.
- **Not AI slop.** No purple gradients, no illustration-driven empty states that
  say nothing, no invented testimonials or metrics.
- **Not a demo.** Every screen is clickable and works; a feature is done when it
  works in the real UI.

## Strategic principles

1. **Density is a feature.** Chat is read in bulk: 15px messages, 36px avatars,
   a floating hover toolbar instead of permanent buttons.
2. **The accent is scarce.** Brick marks the one action in a region. Links and
   focus are blue. Spending brick elsewhere drains it.
3. **Semantic tokens only.** Components use `bg-surface`, `text-secondary` and
   the like, never a hex value and never a `dark:` variant.
4. **Motion carries meaning.** A message from someone else must arrive, not
   appear. Motion that decorates is noise, and reduced motion is respected.
5. **Status is never colour alone.** Every state carries an icon or a label.
