# SprintWire — Phase 2 kickoff

Paste this whole file as the first message in a new session.

---

You are continuing work on **SprintWire**, at `/Users/devagarwalla/Downloads/Kan-ban/sprintwire`.
Repo: `github.com/devag7/sprintwire` (private). Phase 1 is complete and verified. You are starting **Phase 2: Realtime & Documents**.

## Read these first, in this order

1. `../../CONTEXT.md` (gitignored, at repo root) — environment traps, conventions, honest gap list. **Read it before touching anything.**
2. `docs/PROJECT.md` — the spec. §4 (choke point), §7 (AI rules), §11 (phases), §13 (self-host contract) are load-bearing.
3. `packages/api/src/trpc.ts` — the choke point. Every read and write goes through it.
4. `packages/ui/README.md` — design system rules, non-negotiable.

## What exists (Phase 1, done and verified)

```
packages/db      49 tables, 4 migrations, RLS on 43 tables, pgvector, seed script
packages/shared  permissions (incl. agentCan), typed errors, constants
packages/api     choke point + 10 routers, ~85 procedures, 167 tests
packages/auth    better-auth, orgs, invitations, API tokens, 70 tests
packages/ui      3-layer OKLCH token system
apps/server      Fastify: tRPC + auth + health + serves the Next app
apps/web         sign-in/up, workspace + project creation, board/list/table
infra            4-container compose, install.sh, backup/restore
```

**Verified working:** `install.sh` → 4 healthy containers → `https://localhost:8443` serves sign-in → `/api/health` returns `{"status":"ok","database":"ok","storage":"ok"}`. CI and Release workflows green. Multi-arch image on ghcr.

**248 tests passing.** Build 7/7, typecheck 12/12, lint clean, license gate green.

## Non-negotiables (do not violate; they are why the design holds)

1. **TypeScript end to end.** The AI layer's quality depends on one language.
2. **Four containers.** app, Postgres, Valkey, MinIO. A fifth needs redesign, not an exception.
3. **Everything goes through the procedure layer.** No second path to the database.
4. **Components use semantic tokens only** (`bg-surface`, `text-primary`). Primitives are not exposed as utilities; `bg-neutral-700` does not exist. No `dark:` variants.
5. **No code from `kan/`, `plane/`, `platform/`** (siblings of this repo). AGPL/EPL. CI has a provenance guard.
6. **Row-level security is live.** Every workspace-scoped query runs inside a transaction with `sprintwire.workspace_id` set. `withWorkspaceScope` in `@sprintwire/db` is the only supported way.

## Phase 2 scope (from docs/PROJECT.md §11)

**Goal: make it feel alive. This is where "not slow like ClickUp" is earned.**

- WebSocket gateway with Valkey pub/sub fan-out
- Presence, live cursors, typing indicators
- Optimistic mutations with rollback
- **Transaction ordering** so a client never sees a stale read after its own write
- Yjs + Hocuspocus collaborative documents; TipTap editor
- Bidirectional links between documents and work items
- Activity feed, notification system, unified inbox shell
- Calendar and timeline layouts

**Exit criteria:** two browsers, same board, sub-100ms propagation. Documents survive concurrent editing without conflict.

## Things that will bite you (learned the hard way in Phase 1)

- **`~/Documents` is cloud-synced.** If `tsc` seems to hang, run `time` on it. ~0.6s CPU across 3 minutes at 0% CPU means I/O, not types. Set the folder to "Keep Downloaded". A process at 0% CPU is never a compilation problem.
- **Measure before theorising.** A wrong "drizzle type explosion" diagnosis cost hours and a needless rewrite. Relational `with` is fine — 1.2s for the whole package.
- **Don't pipe long commands through `head`/`tail`** — the pipe buffers and you conclude it hung. Redirect to a file and poll.
- **Don't run `pnpm`/`turbo` concurrently with a subagent doing the same.** Lock contention looks like a hang. Call `node_modules/.bin/tsc` and `node_modules/.bin/biome` directly.
- **A green build proves compilation, nothing more.** Four separate startup-breaking bugs passed lint, typecheck and 248 tests, and were caught only by running the real installer: the UI was never served, TLS was never applied, the healthcheck probed the wrong port, and empty env vars read as invalid. **Run the thing.**
- **Env names are one contract in three files** — `apps/server/src/env.ts`, `infra/docker-compose.yml`, `infra/.env.example`. A mismatch does not fail loudly; the app falls back to a default and cannot authenticate. Four drifted and shipped.

## The one open Phase 1 item

Playwright is wired and runs against its own stack (`pnpm --filter @sprintwire/web exec playwright test`). **11 of 17 specs pass.** The six failures are response unwrapping inside `apps/web/e2e/fixtures.ts` — the `trpc()` helper's result shape, not the application; the same flows work in the running installation. Fix this early in Phase 2 so realtime work has a regression net under it.

## How to work

- Commits authored as the repo owner; body explains *why*, not what.
- Every procedure declares `.meta({ permission })`, and an `ai` block if the assistant should reach it.
- Every query filters `workspaceId` and `isNull(deletedAt)`. Tenancy is never inferred from an id alone.
- Non-members get `NOT_FOUND`, not `FORBIDDEN` — otherwise ids are enumerable.
- `errors.*` from `@sprintwire/shared`. Never bare throws. Messages say what went wrong *and* what to do.
- Verify with real output. If you could not run something, say so — do not describe a suite you never executed as passing.

## Start by

1. Reading `../../CONTEXT.md` and `docs/PROJECT.md` §11.
2. Confirming the workspace still builds: `pnpm install && pnpm build && pnpm test`.
3. Proposing a Phase 2 plan before writing code — especially how the WebSocket gateway carries workspace scope, since RLS now requires a transaction-local setting per query and a long-lived socket has no request to hang that on. **That is the first real design problem of this phase.**
