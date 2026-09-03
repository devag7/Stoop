# SprintWire — Product context

> Distilled from `docs/PROJECT.md` (the spec) and `packages/ui/README.md` (the design
> system). Those two files remain authoritative; this one exists so design work starts
> from the same premises without re-reading 600 lines.

register: product

## Product purpose

An end-to-end, self-hosted work platform that replaces the ClickUp + Slack + Notion
subscription stack, with an AI assistant that has real execution authority and an MCP
server so Claude can drive the whole platform with no browser open.

**The differentiator is not "two apps in one binary."** Tasks and messages are one
object graph. A chat message becomes a task in one click and keeps its thread as
context. Every task has a native thread, and it is the same thread. `@`-mentioning a
task in a channel creates a bidirectional link with a live status chip. One inbox
merges chat mentions, assignments, and review requests.

Positioning line: **the self-hosted ClickUp + Slack that Claude can actually operate.**

## Users

Startups and teams of 5–200 currently paying for two or three of ClickUp, Trello,
Jira, Linear, Slack, and Notion, who want to consolidate, own their data, and stop
paying per seat. Technical enough to run four containers. They are switching *from*
tools with excellent interfaces, so a merely correct interface loses.

## The scene

A founder or lead on a 27-inch monitor, mid-morning, ordinary office light, moving
between a board, a channel, and an inbox thirty times an hour. They are scanning, not
reading. Density and instant legibility beat comfort. This is a tool held all day,
not a page visited once, so it must be quiet enough to live behind other thoughts.

## Tone

Precise, plain, unhurried. Technical without jargon-signalling. The product explains
what it did and why it is safe. Copy never sells inside the app.

## Anti-references

- **Not a Slack clone.** Chat serves work; it does not host watercooler culture.
- **Not enterprise-compliance software.** No SOC2 theatre in the UI.
- **Not a marketing surface.** No gradients-as-personality, no hero metrics, no
  illustration-driven empty states that say nothing.
- **Not a demo.** The Phase 1–2 UI is correct and plain, and reads as a wireframe.
  That is the specific failure mode to design away from.

## Strategic principles

1. **Density is a feature.** A work tool is read in bulk. 14px is the product default
   and the scale bottoms out at 11px precisely so rows can tighten.
2. **The accent is scarce.** Copper appears in three places only: primary actions,
   selection, focus. Spending it elsewhere drains it.
3. **Semantic tokens only.** Components cannot reach primitives; the rule enforces
   itself. No `dark:` variants, ever.
4. **Motion carries meaning.** Realtime is the point of the product. A change arriving
   from another person must *arrive*, not appear. Motion that decorates is noise.
5. **Status is never colour alone.** Every state carries an icon or label.
