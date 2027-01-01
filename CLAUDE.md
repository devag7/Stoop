# Stoop: working context for Claude

Open-source team chat, a cheaper Slack you can also host yourself. Live at
`stoop.devshipit.com`; this repository is public. `docs/PROJECT.md` is the spec
and wins on product questions. Keep this file under 10 KB: it loads in every
session. What is only needed for some work goes in the files below.

| Before you work on | Read |
|---|---|
| Screens and styles | `DESIGN.md`; `apps/web/CLAUDE.md` loads by itself there |
| Database, RLS, realtime, edge, AI, jobs, rate limits | `docs/notes/architecture.md` |
| Local set-up, sign-in, e2e stacks, CI | `docs/notes/running.md` |
| Hosted edition, migrations in production, releases | `docs/notes/deploying.md`, `docs/deploy/`, `docs/releasing.md` |
| What was decided, when and why | `docs/PROJECT.md` §16, `docs/notes/build-log.md` |

## The owner's rules

- No AI attribution in commits or PRs, whatever a tool suggests.
- Commit and push only when asked; cloud sessions use their assigned branch.
- Never handle secrets: give the owner the command to run.
- Done means it works in the real UI, seen in a browser. Say what was not checked,
  and never call CI green without reading it.
- The UI is at Slack's level, never a demo. No link previews anywhere.
- Hosting stays free where possible; never spend money or AI credits unasked.
- Out of scope until there is demand: importers, outbound webhooks. No Serena.
- Clean room: `kan`, `plane` (AGPL) and Huly `platform` (EPL) are design reference
  only. Never copy or rewrite their code or schema, or name them in this repo's code.
- Plans: only Free is offered. Pro and Business are shown as planned prices.

## Map

```
apps/web             Next.js 15, React 19, Tailwind 4: the UI; hosted, also the API
apps/server          Fastify (self-host): tRPC, GoTrue proxy, sockets, Hocuspocus, AI turn
apps/edge            Cloudflare Worker (hosted): sockets, documents, the job clock
apps/mcp             MCP server over stdio
packages/api         tRPC routers, Zod, permissions: THE CHOKE POINT
packages/server-core the server without a framework: env, storage, AI adapters, jobs
packages/db          Drizzle schema, migrations, seed
packages/auth, ai, realtime, mail, billing, shared, ui
infra/               compose, install.sh, backup and restore, Helm
```

## What must stay true

- Every read and write goes through a `packages/api` procedure: validated,
  permission-checked, one transaction with the workspace scope set. No other way in.
- Every procedure declares `.meta({ permission, ai })` or `unscoped: { reason }`,
  filters `workspaceId` and `isNull(deletedAt)`, and throws `errors.*`. Someone who
  is not a member gets NOT_FOUND, never FORBIDDEN.
- RLS is forced on every tenant table: an unscoped query silently returns no rows.
  Use `withWorkspaceScope`.
- Events are published after the outer commit (`ctx.afterCommit`), and the browser
  never drops one by its number. The socket carries no data path.
- The AI acts as the user and writes only after a human approved that exact call.
- A variable exists only if code reads it, and matches across
  `packages/server-core/src/env.ts`, `infra/docker-compose.yml` and `infra/.env.example`.
- Only the database is a hard dependency. Migrations are additive: production
  deploys the same merge alongside.

## Conventions

From the owner's `project-structure-conventions` skill (on the Mac, also uploaded
as an account skill) plus this repo's habits:

- **Discover, then follow** the project's own conventions. Here: flat files inside
  `apps/web/components/<feature>/` (no per-component folders). One folder per
  feature in every layer, same feature name in each.
- tRPC's typed client *is* the transport — don't wrap every call. Shared input
  schemas/logic go in `lib/<feature>/`. One router per feature; past a few hundred
  lines split into `lib/<feature>/` keeping the router key.
- Real types, never `any`. Split files past ~400 lines.
- Before deleting, grep code, config, docs and scripts. Delete outright (no shims).
  Parked features are not dead code.
- **A React hook below an early return passes typecheck and lint and crashes in the
  browser** (happened in `ChannelView`). Run the UI tests.
- **Migrations are generated** (`pnpm db:generate`), never hand-written, so snapshots
  stay chained.
- React Query: **cancel then invalidate** after a write, or a refresh joins a stale
  in-flight request (three real bugs). A first load with no data yet is joined,
  not restarted, even with `cancelRefetch`; that was the long "flaky"
  `assistant.spec.ts:110` (a saved AI key never appeared; fixed Oct 31, pinned
  by "a key saved while the list is still loading", which holds the response
  with `route.fetch()` then `fulfill`, since holding the request hides the race).
- **Inside a procedure, use `ctx.db` only, never the shared pool** (or a
  `services.db` captured elsewhere). A request already holds a connection for
  its transaction; asking the pool for a second one deadlocks as soon as every
  connection is held that way. The hosted pool is three per instance, and the
  hosted e2e run hung on it (Nov 2). Hooks a procedure calls take its `db`
  (`TicketIssuer.issue(claims, { db })`).
- Drizzle: use `inArray`, not `= ANY(${arr})`. `exists()` does not parenthesise a
  raw `sql` fragment. A raw `sql` template can't bind a JS `Date`.
- Claim queues with `WITH picked AS MATERIALIZED (SELECT … FOR UPDATE SKIP
  LOCKED LIMIT n) UPDATE … FROM picked`, never `WHERE id IN (SELECT … LIMIT n)`:
  the planner may re-run that subquery per row and claim more than `n`
  (migration `0004`; it depended on table statistics).
- Dates stay `YYYY-MM-DD` strings (`new Date('YYYY-MM-DD')` is UTC midnight).
- Commit messages: conventional prefix with scope (`feat(work):`, `fix(dev):`…),
  a plain-English subject saying what the user gets, and a long body explaining
  *why*. No trailer (see the rules above).
- Tests: prove things against real Postgres/real binaries where fakes could lie
  (fakes hid the RLS token bug, the approval-flag bug, the `exists()` bug).
  Mutation-test new checks. Never hide a flake behind a retry; find the cause.
  e2e: wait for hydration (`fillWhenReady`, `clickUntil` in fixtures).

## Run and check

Node 22, pnpm 10, Docker. Set-up, logins and ports: `docs/notes/running.md`.

```bash
pnpm dev          # web :3001, API :3000
pnpm lint && pnpm typecheck && pnpm test    # then pnpm test:e2e, pnpm license:check
```

- `apps/server` loads the other packages from `dist`: rebuild them after an edit.
- Never run `next build` while `next dev` runs. `apps/web/next.config.ts` imports
  nothing local.
- `pnpm test:e2e` rewrites the tracked `apps/web/next-env.d.ts`: revert it.
- A new variable also goes in `turbo.json`, or Turbo strips it.
- Release (image and smoke test) runs only on `main`: read it after a merge. A push
  to `main` cancels the run before it.
