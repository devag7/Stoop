# SprintWire — Phase 3 kickoff

Paste this whole file as the first message in a new session.

---

You are continuing work on **SprintWire**, at `/Users/devagarwalla/Downloads/Kan-ban/sprintwire`.
Repo: `github.com/devag7/sprintwire` (private). Phases 1 and 2 are complete and verified. You are starting **Phase 3: Chat & Unification** — the phase that builds the differentiator.

## Read these first, in this order

1. `../../CONTEXT.md` (gitignored, at repo root) — environment traps, conventions, honest gap list. **Read it before touching anything.**
2. `docs/PROJECT.md` — the spec. §1 (the differentiator), §4 (choke point), §6 (data model), §7 (AI rules), §11 (phases).
3. `packages/api/src/trpc.ts` — the choke point. Every read and write goes through it, and Phase 2 added event emission and write ordering to it.
4. `packages/db/src/schema/chat.ts` — `threads`, `messages`, `reactions`, `workItemMessageLinks`. **The tables Phase 3 is about already exist and were designed for it.** Read them before designing anything.
5. `packages/realtime/src/events.ts` — topic algebra. Chat fans out on these.
6. `packages/ui/README.md` — design system rules, non-negotiable.

## What exists

```
packages/db         49 tables, 5 migrations, RLS on 44 tables, pgvector, seed script
packages/shared     permissions (incl. agentCan), typed errors, constants
packages/api        choke point + 12 routers, ~100 procedures, 226 tests
packages/auth       better-auth, orgs, invitations, API tokens, 80 tests
packages/realtime   event envelope, topic algebra, refcounted pub/sub, presence, 38 tests
packages/ui         3-layer OKLCH token system
apps/server         Fastify: tRPC + auth + health + WebSocket gateway + Hocuspocus, 30 tests
apps/web            board/list/table/calendar/timeline, documents + TipTap, inbox, presence, 27 tests
infra               4-container compose, install.sh, backup/restore
```

**412 unit tests. 22 Playwright specs. Build 7/7 packages + apps. Licence gate green (295 packages).**

### Phase 2, verified

Both exit criteria met and measured, not asserted:

- **Two browsers, one board, no reload** — a change propagates in **113–162ms** end to end (`apps/web/e2e/specs/realtime.spec.ts`). That number is the whole observable loop: mutation, commit, publish, socket, invalidate, refetch, paint, plus Playwright's polling. Not propagation alone.
- **Documents survive concurrent editing** — two browsers converge on both contributions, and the text survives a reload (`apps/web/e2e/specs/documents.spec.ts`).

## The board-drag flake — closed

Fixed in `a5f3f09`. It was never a focus or re-render problem. The spec pressed
`ArrowRight` and `Space` back to back; dnd-kit recomputes `over` in a later commit
than the key handler runs in, so the drop frequently landed while `over` was still
the dragged card itself. dnd-kit announced "was dropped on Wire up the boiler" and
nothing moved. The spec now presses the arrow key until the live region reports the
card is over In Progress, then drops. 14 consecutive runs green, against 3 failures
in 12 before.

The sibling escape test had the mirror-image defect — it escaped before the card had
moved, so it would have passed even if cancelling were broken. Also fixed.

### Real finding worth acting on in Phase 3

**Keyboard drag needs two to three arrow presses to cross one column.** A press moves
the card by an amount that depends on where it sits inside its column, rather than
advancing one column per press. That is a genuine accessibility wart in
`BoardLayout.tsx` — a keyboard user pressing → once expects to land in the next
column. The test now compensates by pressing until it arrives, which is honest for a
test but is not a fix for the interaction. Consider a custom `coordinateGetter` that
snaps to the next column.

## What Phase 3 is (docs/PROJECT.md §11)

**This is the reason the product exists. Everything before it was table stakes.**

- Channels, DMs, group DMs, threads, reactions, file sharing, mentions
- **Message → work item in one click, thread preserved as context**
- **Work item threads that are the same objects as channel threads**
- **`@`-mention a work item in chat → bidirectional link with a live status chip**
- Unified inbox merging chat mentions, assignments, and review requests
- Cross-surface search
- Command palette across every entity type

**Exit criteria** — A conversation in `#eng` produces three tasks without leaving the channel, and each task carries its originating discussion.

## The design constraint that makes this phase different

The unification is **a database invariant, not an integration**. One `threads` table, owned by a channel, message, work item, *or* document, with check constraints enforcing exactly one owner. A work-item comment and a chat message are literally the same row in `messages`.

This is already built and already verified: the database rejects a thread with no owner and one with two. **There is no second comment system. Do not add one.** If a design step wants "work item comments" as their own table, that is the signal something has gone wrong.

## Non-negotiables (do not violate; they are why the design holds)

1. **TypeScript end to end.** The AI layer's quality depends on one language.
2. **Four containers.** app, Postgres, Valkey, MinIO. A fifth needs redesign, not an exception.
3. **Everything goes through the procedure layer.** No second path to the database. Phase 2 held this even for Hocuspocus, which loads and saves documents through `document.loadState` / `document.saveState` rather than a database handle — because `documents` is under RLS and the "fix" would have been a connection that bypasses the policy.
4. **Components use semantic tokens only** (`bg-surface`, `text-primary`). Primitives are not exposed as utilities; `bg-neutral-700` does not exist. No `dark:` variants.
5. **No code from `kan/`, `plane/`, `platform/`** (siblings of this repo). AGPL/EPL. CI has a provenance guard.
6. **Row-level security is live.** Every workspace-scoped query runs inside a transaction with `sprintwire.workspace_id` set.

## What Phase 2 built that Phase 3 should use rather than reinvent

**Realtime.** `ctx.emit({ topic, type, payload })` inside any workspace procedure. The choke point stamps the workspace's commit-ordered counter, publishes **after** the transaction commits, and drops everything if it rolled back. Chat messages fan out this way — do not add a second publish path.

**The write-ordering fence.** `workspace_event_seq` gives each write a commit-ordered number, reported on the `x-sprintwire-seq` header. The client drops any event at or below what it has already applied, which is what stops an optimistic message from rendering twice. A chat client gets this for free by using `useTopic`.

**Topics.** `topics.workspace / project / workItem / document / user / membership` in `@sprintwire/realtime`. Phase 3 needs a `channel` scope — add it to `TOPIC_SCOPES` and `topics`, and check `mayWatch` in `apps/server/src/realtime/gateway.ts`: a socket may only watch a channel it is a member of, the same way `user` topics are already restricted to their owner.

**Activity and notifications.** `recordActivity` and `notify` in `packages/api/src/lib/activity.ts`, both written **inside the mutation's transaction**. A mention notification is a `notify` call, not a new mechanism. The unified inbox already reads one table in one order.

**Presence and ephemeral signals.** `signal` frames (rate limited per socket) carry cursors and typing indicators, and never touch Postgres. A typing indicator in chat is a `signal`, not a row.

## The UI bar — read this before writing a component

**The Phase 1–2 UI is scaffolding, and the user has said so explicitly.** It is
correct — semantic tokens only, no primitives, keyboard-navigable, WCAG AA
contrast, real focus rings, honest empty states — and it is *plain*. It looks
like a competent wireframe, not like Linear, ClickUp or Slack. That gap is real
and it is not a matter of taste.

What is actually missing, concretely:

- **Density.** Everything is at comfortable spacing. A work tool is read in
  bulk; Linear's board fits roughly twice the cards in the same height. Row
  height, card padding and the type scale all need tightening, and `packages/ui`
  already bottoms out at 11px with 14px as the product default to support it.
- **Depth and separation.** Cards are a 1px border on a flat ground. There is no
  elevation language — no resting shadow, no lift on hover, no pressed state.
  The token system has the layers for it and nothing uses them.
- **Motion.** There is almost none. No transition on hover, no enter/exit on
  cards appearing from a realtime event, no optimistic-write settle. A board
  where other people's changes *appear* without any transition reads as a page
  refresh, which undoes what Phase 2 was for.
- **The card itself.** `WorkItemCard` shows an identifier, a title, a state dot,
  a priority icon and a date. No assignee avatars, no labels, no sub-item count,
  no comment count, no cycle chip. Those exist in the schema and are the things
  that make a board *scannable* rather than merely correct.
- **Chrome.** There is no application shell — no persistent sidebar, no
  workspace switcher, no breadcrumb, no global search field, no command palette.
  Every page is a bare centred column. This is the single biggest reason it
  reads as a demo.
- **Empty and loading states.** Skeletons are grey rectangles that do not match
  the shape of what loads. Empty states are a title and a sentence with no
  illustration or affordance.

**Phase 3 is where this gets fixed, and not as a "polish pass at the end."**
Chat is the most visually demanding surface in the product — message grouping,
avatars, hover actions, unread dividers, jump-to-latest, typing indicators — and
building it at the current bar would set the bar permanently. Build the app
shell and the elevation/density language *first*, then chat inside it.

Two hard rules stay in force while doing it: semantic tokens only (`bg-surface`,
not `bg-neutral-700` — the primitive is not exposed as a utility and cannot be
reached), and no `dark:` variants (tokens resolve per theme). Read
`packages/ui/README.md` before the first component. Its §Color notes that the
copper accent appears in exactly three places — primary actions, selection,
focus — and that spending it anywhere else drains it.

There is a `/impeccable` skill installed on this machine for frontend design
work. Use it.

## Things that will bite you (learned the hard way)

- **`~/Documents` is cloud-synced, and it corrupts `node_modules`.** Phase 2 ended with `playwright-core/lib/coreBundle.js` present but empty — a dataless placeholder — which presents as `TypeError: Cannot read properties of undefined` from Playwright's own CLI. Fixed by deleting the `.pnpm` entries and reinstalling. If a package that worked an hour ago starts failing inside its own internals, check the file size before you debug your code. Set the folder to "Keep Downloaded"; moving the repo to `~/dev` would end it permanently.
- **A process at 0% CPU is never a compilation problem.** `time` it before theorising.
- **Don't pipe long commands through `head`/`tail`** — the pipe buffers and you conclude it hung. Redirect to a file and poll.
- **A green build proves compilation. A green unit suite proves the code matches its fakes.** Phase 2 opened by finding four defects that every static check had passed, two of which were *held in place* by tests whose fixtures encoded the bug. Run the real thing.
- **Check `dist` before doubting `src`.** A hand-edited `packages/db/dist` survived a "successful" turbo build for an entire phase, because turbo's cache key is the source hash.
- **Calendar dates are not timestamps.** `new Date('2026-03-03')` is midnight UTC. See `apps/web/lib/dates.ts`; run its tests under `TZ=Pacific/Kiritimati` and `TZ=Pacific/Midway`, not just locally.
- **Env names are one contract in three files** — `apps/server/src/env.ts`, `infra/docker-compose.yml`, `infra/.env.example`. A mismatch does not fail loudly.

## How to work

- Branch is `phase-2-realtime` with 14 commits, **not pushed and not merged**. Decide with the user whether to merge to `main` before starting Phase 3.
- Commits authored as the repo owner. **No Claude co-author trailer** — the user's explicit preference, recorded in `../../CONTEXT.md` §9. Body explains *why*, not what.
- Every procedure declares `.meta({ permission })`, and an `ai` block if the assistant should reach it.
- Every query filters `workspaceId` and `isNull(deletedAt)`. Tenancy is never inferred from an id alone.
- **A channel is inside the workspace boundary, so RLS is not the whole answer** — the same lesson the inbox taught. A private channel's messages are not readable by every workspace member, so channel membership has to be a predicate in the query, exactly as `user_id` is in `packages/api/src/routers/inbox.ts`.
- Non-members get `NOT_FOUND`, not `FORBIDDEN` — otherwise ids are enumerable.
- `errors.*` from `@sprintwire/shared`. Never bare throws — the choke point maps them to transport codes.
- Verify with real output. If you could not run something, say so.

## Start by

1. Reading `../../CONTEXT.md`, `docs/PROJECT.md` §11, and — if `graphify-out/` exists —
   `graphify-out/GRAPH_REPORT.md`, then querying the graph
   (`graphify query "how does the choke point reach the database"`) instead of
   re-reading packages file by file. That is what it is there for.
2. Confirming the workspace still builds: `pnpm install && pnpm build && pnpm test`, then `pnpm --filter @sprintwire/web exec playwright test`.
3. Reading `packages/db/src/schema/chat.ts` closely. The schema already encodes the unification, and the first real design question of this phase is **how a message becomes a work item without either of them becoming a copy of the other** — the thread has to survive the conversion as context, and the check constraints decide what "survive" can mean.
4. Proposing a Phase 3 plan before writing code.
