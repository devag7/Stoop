# SprintWire — Phase 4 kickoff

Paste this whole file as the first message in a new session.

---

You are continuing work on **SprintWire**, at `/Users/devagarwalla/Downloads/Kan-ban/sprintwire`.
Repo: `github.com/devag7/sprintwire` (private). Phases 1, 2 and 3 are complete, verified, and
pushed. You are starting **Phase 4: AI & MCP** — the headline, and the launch video.

## Read these first, in this order

1. `../../CONTEXT.md` (gitignored, repo root) — environment traps and conventions. **Read it first.**
2. `docs/PROJECT.md` — the spec. §7 (AI rules — non-negotiable), §8 (MCP), §11 (phases), §4 (choke point).
3. `packages/api/src/trpc.ts` — the choke point. The tool registry is derived from what it enforces.
4. `packages/api/src/meta.ts` — `.meta({ ai })`. **Every procedure already declares this.** The
   registry is a read of it, not a new list to maintain.
5. `packages/shared/src/permissions.ts` — `agentCan` and `AGENT_DENIED`. An agent is bounded more
   tightly than the person it acts for, and that is already enforced.

## What exists

```
packages/db         49 tables, 5 migrations, RLS on 44 tables, pgvector, seed
packages/shared     permissions (incl. agentCan), typed errors, constants
packages/api        choke point + 16 routers, ~120 procedures, 264 tests
packages/auth       better-auth, orgs, invitations, API tokens, 80 tests
packages/realtime   topics (incl. channel), envelope, refcounted bus, presence, 39 tests
packages/ui         3-layer OKLCH token system
apps/server         Fastify: tRPC, auth, health, WS gateway, Hocuspocus, storage signer, 32 tests
apps/web            board/list/table/calendar/timeline, documents, chat, work items, inbox,
                    command palette, app shell
infra               4-container compose, install.sh, backup/restore
```

**452 unit tests locally; 468 on CI, where the 16 RLS tests against a real Postgres also run.
38 Playwright specs. CI is green on all four jobs — lint/typecheck/test, e2e, licences, provenance.**

### Phase 3, verified

The exit criterion is a passing test (`e2e/specs/unification.spec.ts`): a conversation in a channel
produces three tasks with `page.url()` asserted unchanged throughout, and each task carries a link
back to the message it came from.

Every Phase 3 deliverable is built: channels, DMs, group DMs, reply threads, reactions, file
sharing, mentions; message → work item; work item threads that are the same `messages` rows;
`@`-mentions with a live status chip; the unified inbox; cross-surface search; the command palette.

## What Phase 4 is (docs/PROJECT.md §11)

- BYO key management with envelope encryption; adapters for Anthropic, OpenAI, Google, OpenRouter, Ollama
- **Tool registry auto-derived from tRPC `.meta({ ai })`** — do not hand-write a tool list
- Embedding pipeline; pgvector semantic search with citations
- Agent runtime: tool loop, confirm-before-write diffs, permission inheritance, full audit log
- In-app assistant UI
- **MCP server — stdio and streamable HTTP with OAuth 2.1**
- Scheduled agents with cron triggers and tool allowlists
- Automation rules engine

**Exit criteria** — Claude Desktop connects, plans a sprint, and creates the work items, with every
action logged, permission-checked and confirmed. Recorded as the launch video.

## What is already in place for you

- **`.meta({ ai })` on every procedure**, with `expose`, `description`, `mutation` and `risk`.
  `risk: 'destructive'` already marks the ones that need a confirmation step.
- **`agentCan` / `AGENT_DENIED`.** `message:delete_any`, `workspace:manage_members`,
  `project:delete`, `api_token:manage` and others are withheld from agents regardless of role.
  A secondary permission check inside a procedure must split on `ctx.actor.kind` the way
  `message.remove` does — asking plain `can` for both hands an agent a power its grant withholds.
- **`ctx.actor.kind === 'agent'`** already flows through the choke point, and `recordActivity`
  stamps `actorType` from it.
- **`ai_audit_log` and `ai_keys` tables exist.** Read them before designing.
- **Cross-surface search** (`search.query`) already ranks work items, documents, projects,
  channels and messages together. Semantic search should extend it, not replace it.
- **`ctx.storage`** is a two-method signer interface, so the API package has no AWS SDK dependency.
  Follow that pattern for provider adapters: an interface in `context.ts`, the implementation in
  `apps/server`.

## Non-negotiables

1. **TypeScript end to end.**
2. **Four containers.** app, Postgres, Valkey, MinIO. A fifth needs a redesign, not an exception.
3. **Everything goes through the procedure layer.** The AI calls typed procedures or it does
   nothing. It never reaches the database, and it never gets a second path.
4. **The AI never invents data** (§7).
5. **Semantic tokens only** (`bg-surface`, `text-primary`). No `dark:` variants.
6. **No code from `kan/`, `plane/`, `platform/`** — they live in `~/Documents/Kan-ban/`, outside
   this tree, and CI has a provenance guard.
7. **Row-level security is live.**

## Things that will bite you

- **Two migration paths existed and disagreed.** `5ab8315` pinned `runMigrations` to the table and
  schema drizzle.config.ts uses — and stranded every database migrated before it, whose history is
  in `drizzle.__drizzle_migrations`. `84beb85` adopts those records before migrating, and takes the
  advisory lock the file had wrongly claimed drizzle takes (it does not; 0.44.7 has none). If you
  add a third entry point, match the ledger *and* the lock.
- **A green unit suite proves the code matches its fakes.** The channel visibility predicate
  shipped as invalid SQL (`exists()` does not parenthesise a raw fragment) and 31 unit tests
  asserting on that SQL all passed. Run the real thing.
- **Check CI.** It was red for ten commits of this session before anyone looked. `gh run list`.
- **The fake db refuses a fixture missing a selected column**, and records insert values in
  `op.values`, not `op.params`. An assertion on `params` for an insert passes vacuously.
- **`~/Documents` is cloud-synced and corrupts `node_modules`.** The repo lives in `~/Downloads`
  for that reason. Do not move it back.
- **Calendar dates are not timestamps.** See `apps/web/lib/dates.ts`.
- **Env names are one contract in three files** — `apps/server/src/env.ts`,
  `infra/docker-compose.yml`, `infra/.env.example`.

## How to work

- Commits authored as the repo owner. **No Claude co-author trailer** — recorded in `../../CONTEXT.md` §9.
  Body explains *why*, not what.
- Verify with real output. If you could not run something, say so.
- `pnpm build && pnpm test && pnpm lint && pnpm license:check && pnpm test:e2e` before every push,
  and check `gh run list` after.

## Start by

1. Reading `../../CONTEXT.md`, `docs/PROJECT.md` §7 and §8, and `packages/api/src/meta.ts`.
2. Confirming the workspace is green: `pnpm build && pnpm test && pnpm test:e2e`.
3. Reading `packages/db/src/schema/ai.ts` — the key, audit and agent tables already encode the
   design, and the first real question of this phase is how a tool call proves it was permitted.
4. Proposing a Phase 4 plan before writing code.
