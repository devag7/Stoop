# Architecture, in detail

How the pieces work and why. `docs/PROJECT.md` is the spec. Moved word for word out of the root `CLAUDE.md` on 2 Jan 2027, so that it is read when needed and not loaded in every session.
Section numbers: 1, 2, 3, 9, 10 in [build-log.md](build-log.md), 4 in [architecture.md](architecture.md), 5 in `apps/web/CLAUDE.md`, 6 in the root `CLAUDE.md`, 7 in [running.md](running.md), 8 in [deploying.md](deploying.md).

## 4. Architecture

```
apps/web     Next.js 15 (App Router, React 19), Tailwind v4 — the UI; hosted, also the API
             (one catch-all route over server-core, off unless STOOP_HOSTED=true)
apps/server  Fastify (self-host): tRPC, the /auth/v1 proxy to GoTrue, WS realtime gateway,
             Hocuspocus (in-process), AI turn route; mounts Next as a catch-all
packages/server-core  the server minus the framework: env, storage, sealing, rate limits,
             sign-in mode, AI adapters + agent driver + scheduler, due jobs, document text
apps/mcp     MCP server over stdio, published as @stoop/mcp
packages/db        Drizzle schema, migrations (drizzle/), seed, migrate runner
packages/api       tRPC routers + Zod + RBAC — THE CHOKE POINT
packages/auth      GoTrue sessions, API tokens, invitation redeem, first-owner setup
packages/ai        tool registry derived from router .meta({ ai }), agent runtime
packages/realtime  event topics, refcounted bus, presence (Valkey)
packages/shared    shared types/constants;  packages/ui  tokens + design system
infra/             docker-compose (prod + dev override), install.sh, backup/restore, Helm
```

**The single choke point.** Every read and write — web, AI agent, MCP, schedulers —
goes through `packages/api` procedures: Zod-validated, permission-checked, one
transaction per request with the workspace scope set for RLS. There is nowhere else
to reach the database from. This is the most important rule in the codebase.

Key mechanics:

- **RLS is real**: ENABLE + FORCE on every tenant table, app connects as the
  non-superuser role `stoop_api`. A migration refuses to run if a new tenant
  table lacks a policy. **The FORCE-RLS trap** (hit 4+ times): an unscoped query on a
  workspace-policied table silently returns zero rows. Use `withWorkspaceScope`, or
  for reads before a workspace is known, a `SECURITY DEFINER` function with a pinned
  `search_path` and EXECUTE revoked from PUBLIC (all in `0002_row_level_security`).
- **Every procedure** declares `.meta({ permission, ai })` or `unscoped: { reason }`;
  `authz-matrix.test.ts` sweeps them all. Queries filter `workspaceId` and
  `isNull(deletedAt)`. Errors come from `errors.*` and are mapped to tRPC codes by a
  `typedErrors` middleware; non-AppError internals are masked (raw SQL once leaked).
  Non-members get NOT_FOUND, never FORBIDDEN.
- **Failed procedures roll back** via a `Rollback` rethrow (tRPC swallows resolver
  errors, so they used to commit).
- **Transaction ordering**: per-workspace counter table `workspace_event_seq`
  (not a SEQUENCE — `nextval` follows allocation order, not commit order). Bumped
  last before commit; events publish after commit, stamped with it. The
  browser applies every event (listeners re-read). It must never drop events
  by number: one write's events share one, so the old per-tab "echo fence"
  and its `x-stoop-seq` header lost reactions and mentions live (removed Dec 2).
- **After commit**: `ctx.afterCommit(task)` runs work (email, events) after the
  *outermost* transaction commits, which is `authed`'s: `workspaceScoped`'s is
  only a savepoint inside it, still holding the counter's row lock (events
  published there until Oct 29). Never on rollback; a failed task is logged via
  `ctx.log` and the request still succeeds. A task reports back by setting a
  field on the returned object (`invitation.create` → `emailed`).
- **Realtime**: the socket is not a data path. Writes are tRPC/HTTP; the socket
  carries fan-out, presence, cursors, typing, huddle signalling. It authenticates by
  session cookie on upgrade (never a query-string token), checks Origin (don't
  remove it), and holds a capability, not a scope. Channel subscribes re-check
  `channel.byId` every time. Topics `stp:1:<workspaceId>:<scope>[:<id>]`.
  Event types must be `letters.letters` (validated at emit). Notification events
  carry no body.
  Hosted, the socket is the edge's (another host, no cookie): the browser gets a
  60-second Ed25519 ticket from `realtime.ticket` / `realtime.collabTicket` (human
  sessions only; it names the GoTrue `sessionId` now on `Session`) and sends it as
  the first frame or the Hocuspocus token. `resolveTicketPrincipal` is the edge
  callbacks' live-session check.
  The edge calls the app back on `/api/internal/{realtime/authorize, collab/load,
  collab/save, tick}` (`server-core/src/http/internal.ts`): HMAC over method,
  path and exact body with `EDGE_INTERNAL_KEY` (404 without one), then the
  ticket's person re-checked, then procedures run as them. A caller rethrows
  procedure errors as `TRPCError`, so read the code from either (`failureCode`;
  checking only `AppError` turned every private channel into a 500). Vercel's
  deployment protection blocks those calls unless the edge has
  `VERCEL_PROTECTION_BYPASS`.
- **Job clock (hosted)**: no timers on Vercel. The edge's Ticker DO calls
  `/api/internal/tick`; `createClock` runs one pass of reminders, scheduled
  messages and (one) scheduled agent, answers `more` when a batch came back
  full and `nextDueAt` from `stoop_next_due_at()` (migration `0008`, mirrors
  the claim rules). Model calls time out at `MODEL_CALL_TIMEOUT_MS` (60 s) so
  a pass stays under the function cap.
- **Activity, notifications, inbox** are written inside the mutation's transaction.
- **Private channels** are a query predicate (public, or a membership row with
  `leftAt` null), not RLS. Invisible ⇒ NOT_FOUND. Posting requires membership.
  Nobody edits others' messages, including owners; delete-any is moderation.
- **Docs**: Yjs + Hocuspocus in the app process, state loaded/saved through
  procedures under RLS (never a bypass connection). Rooms `<workspaceId>:<docId>`.
  TipTap 3 (`undoRedo` off so Yjs owns undo; `CollaborationCaret`).
- **AI**: tools are generated from the router (names `^[a-zA-Z0-9_-]{1,64}$`).
  Confirm-before-write is a DB row: `ai.propose` (agent) → `ai.approve` (human actor
  only) → the call presents the row id; `spendApproval` checks the args hash and
  consumes it in the same transaction. Missing approval ⇒ HTTP 412,
  `AI_CONFIRMATION_REQUIRED`. The agent loop is `POST /api/ai/turn`, deliberately not
  tRPC (no transaction held across model round trips). API tokens act as **agents**,
  never humans. `AGENT_DENIED` blocks anything that creates authority outliving the
  conversation (invite members, manage agents/automations/integrations/keys).
- **BYO keys**: AES-256-GCM, per-row key via HKDF from `ENCRYPTION_MASTER_KEY`, row
  identity as AAD; never returned, never logged. No master key ⇒ refuse to store.
  Three raw-`fetch` adapters (Anthropic, Google, OpenAI-compatible for
  OpenAI/OpenRouter/Azure/Ollama), no SDKs. Spend caps enforced before decryption
  with operator-supplied prices (`AI_BUDGET_EXHAUSTED`, 402).
- **Embeddings** are `vector(1536)`; a dimension mismatch is refused loudly (only
  OpenAI-family or a 1536-dim Ollama model works). Never tested with a real key.
- **Scheduled agents**: claim function with a lease and `FOR UPDATE SKIP
  LOCKED`; allowlist intersected with the user's permissions;
  `auto_approve_tools` is stored but deliberately not honoured. The old
  task-automation engine was removed with the pivot; chat workflows are
  rebuilt in Phase 4 with the same rules (ignore events caused by automations,
  no outbound webhooks, no agent runs without the approval rules).
- **Huddles**: WebRTC mesh (≤6 peers), media never touches the server. Need a secure
  context (https or localhost). `STOOP_ICE_SERVERS` empty by default on
  purpose (no public STUN leak); strict networks need TURN.
- **Rate limits**: Valkey-backed with Valkey, in-memory without (one replica), fail open, before `authed`.
  Hosted (many instances, no Valkey): `api:` stays per instance, `ai:`/`auth:`/`import:`
  and credential guesses go to Postgres (`stoop_rate_limit_hit`, migration `0007`,
  `createTieredRateLimiter`). `AUTH_ATTEMPTS_PER_MINUTE` configurable. `TRUST_PROXY` defaults off.
- **Poolers**: `DATABASE_POOL_MODE=transaction` behind a transaction pooler (Supabase 6543,
  PgBouncer) turns prepared statements off. TLS comes from the URL (`?sslmode=require`);
  never pass `ssl: false` with a hosted URL, it overrides the URL. Migrations need a direct
  or session connection (they hold a session advisory lock).
- **Degrade, don't die**: only the DB is a hard dependency. `/api/health` returns
  200 "degraded" if S3/Valkey are down, 503 only for the DB.
- **Env contract**: a variable exists only if code reads it. It must match across
  `packages/server-core/src/env.ts`, `infra/docker-compose.yml`, `infra/.env.example`
  (and Helm); `env-contract.test.ts` enforces it.

