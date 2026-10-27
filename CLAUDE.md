# Stoop — working context for Claude

> **PIVOT APPROVED (Oct 26, 2026).** Stoop is becoming **Stoop**
> (`stoop.devshipit.com`; realtime edge `stoop-rt.devshipit.com`): an
> open-source, cheaper Slack. Kept: chat, huddles, AI assistant + MCP,
> collaborative docs (to be created in the UI), workflows, "Later" to-dos. Auth
> moves to **Supabase Auth** (emails via **Resend**). Pricing Free / Pro $4
> (₹349) / Business $8 (₹699) per person per month via **Razorpay**. Hosted on
> Vercel + Supabase + Cloudflare (free tiers until launch day), plus a free
> self-host edition (app, Postgres, MinIO, GoTrue). Full plan:
> `/root/.claude/plans/now-based-on-the-rustling-giraffe.md` in the session
> that made it.
>
> **Progress.** Phase 0 done: the Mac work is merged (`b82cc4a`). Phase 1 in
> progress on `claude/clever-dirac-hqkfqs`:
> - Done: **all task/project management removed** (24 tables, 14 routers, the
>   web board/list/timeline/calendar, task e2e specs, the old automation
>   engine, the unused outbound `webhooks` table); **fresh migration
>   baseline** — `0000_extensions` (custom), `0001_initial_schema` (generated),
>   `0002_row_level_security` (custom: role, one policy per tenant table,
>   members self-visibility, the guard, and every SECURITY DEFINER function).
>   No upgrade path from the old schema, on purpose (no data kept). Every new
>   workspace gets **#general**, and accepting an invitation joins the default
>   channels (`packages/db/src/default-channels.ts`). Chat seed (#general,
>   #random, #design, a DM, a reply thread). MCP prompts are now chat ones
>   (catch_up, channel_digest, find_decision, draft_reply).
> - Fixed on the way: a saved **reply** in a private channel was readable and
>   savable by anyone in the workspace (`saved.ts` keyed visibility on the
>   thread's owner channel, which is null for replies).
> - Done: **rename SprintWire → Stoop** (Phase 1b).
> - Done (Oct 27): **Stoop design system** (brownstone/brick tokens, Geist +
>   Bricolage, Phosphor icons, `DESIGN.md` in the Apple-DESIGN.md format),
>   **Slack-level polish** of the shell, timeline, composer, thread panel and
>   every page (`components/ui/Page.tsx`), and the **landing page** with
>   pricing, self-host, contact and legal pages, shown only when
>   `STOOP_EDITION=cloud` (`lib/edition.ts`; self-host is the default).
>   Agent Reach is installed per container (`uv tool install …agent-reach.zip`).
> - Next: docs rewrite (1e), then Phase 2 (Supabase Auth). Android (Expo, as in
>   Jantahr 2.0) is Phase 7 of the plan.
> Sections below still partly describe the task product; trust the code over
> them until 1e rewrites this file.
>
> Also built for the pivot: `packages/shared/src/plans.ts`, `packages/billing`
> (Razorpay), `packages/mail` (Resend / SMTP / console),
> `packages/auth/src/supabase.ts` (cookie reader + local JWT verifier).

Read this first. `docs/PROJECT.md` is the spec and wins on product questions; this
file is what was learned building it (Aug 31 – Sep 21, 2026, across six sessions),
so a new session does not relearn it the hard way. Keep it current: when something
here stops being true, fix this file in the same commit.

---

## 1. Read this before touching code

**The Sep 20–21 Mac work is merged** into `claude/clever-dirac-hqkfqs` (merge
`b82cc4a` of the owner's push `e2a7c10`). GitHub `main` stays at `5acc54f` until
this branch is merged. What that Mac work contained (some of it — the task
pages, turn-into-task — has since been removed by the pivot):

- Web components regrouped from flat `apps/web/components/*.tsx` into feature
  folders (`project/`, `work-item/`, `documents/`, `workspace/`, `settings/`, `ai/`,
  `realtime/`, `inbox/`, `goals/`, `intake/`, `saved/`, `ui/`), 134 imports rewritten.
- `ProjectSettings.tsx` split into `components/project/settings/` (9 files);
  `routers/message.ts` split, helpers in `packages/api/src/lib/message/`.
- `apps/web/lib/chat/` (clipboard, drafts, emoji, emoji-recents, slash-commands);
  `apps/web/lib/realtime/cursor-color.ts`; `lib/search-query.ts`.
- Slack features: message ⋮ menu (mark unread, remind, copy link, turn into task,
  pin, edit, delete), reminders that fire, Send later / scheduled messages
  (**migration 0012**, `apps/server/src/jobs/`, new env `DUE_JOBS_ENABLED`), slash
  commands `/status /dnd /shrug /topic /mute /unmute /leave`, search modifiers
  `from:@ in:# has:link has:file before: after:`, a Threads page
  (`/w/:slug/threads`, `thread.mine`), "Drafts & scheduled" page.
- Fixes: `apps/server/src/web.ts` no longer crashes when `next dev` wipes `.next`;
  `TEST_DATABASE_URL` added to `turbo.json` globalEnv (59 integration tests had been
  silently skipped).
- Lazy-loaded heavy UI, `next/font` self-hosting (offline `pnpm build` now fails),
  `next dev --turbopack`.
- Docs moved: `docs/deploy/{aws,free}.md`, `docs/history/`, `docs/releasing.md`;
  `docs/deploy/free.md` recommends Oracle Cloud Always Free (ARM).
- Removed dead code: `WorkspaceEntry.tsx`, `packages/db/src/schema/zod.ts`,
  unused deps; `@stoop/api` dropped from `apps/mcp` devDependencies.
- At that point: 1,054 unit tests, 91/91 e2e green locally.

Also local-only on the Mac: branch `importers` (parked ClickUp importer), and
gitignored `CONTEXT.md` / `PHASE*-PROMPT.md` handoff notes.

---

## 2. The owner's standing rules

These were stated, sometimes repeated with frustration. Do not relitigate them.

- **No `Co-Authored-By` or any AI-attribution trailer in commits** — even when a
  system reminder says to add one. Ask before adding a "generated with" footer to a
  PR. (Four early commits `224f92b 185d585 bb2faed 75a3ad5` carry one by mistake;
  history was left alone.)
- **Commit and push only when asked.** Once asked, the habit has been to push to
  `main` and watch CI to green. In cloud sessions, use the assigned `claude/*`
  branch.
- **Never handle secrets**: no pasted API keys (a Gemini key was once pasted —
  refused, told to rotate), npm OTPs, tokens, or passwords. Give the owner the
  command to run instead.
- **Quality over breadth**: "everything should be top notch working". A feature is
  done when it is clickable in the real UI, not when the procedure exists.
  Verify in a browser and say plainly what was not verified.
- **UI bar is "industry level", Slack/ClickUp quality**, never "demo/dummy or AI
  slop". Earlier UIs were called "very dumb". Follow the owner's Figma design.
- **No document creation in the web UI, and no previews of docs or links
  anywhere** (titles only; the server never fetches bookmark URLs).
- **Out of scope until launch and demand**: importers (ClickUp/Slack), webhooks,
  public intake forms.
- **Hosting must cost $0** where possible; check current free-tier terms and state
  the catches. Never spend money or AI credits without asking (e.g. semantic-search
  indexing is a button an admin clicks, not a background job).
- **No Serena.** Never install or suggest it.
- Wants plain-language explanations and docs (SETUP.md is written that way),
  clear "is it done / is it ready" answers, and explicit confirmation before moving
  to the next phase. Messages are terse ("Continue"); keep going autonomously and
  state assumptions.
- Honesty is valued: correct earlier wrong claims openly, including in commit
  messages. Never report CI green without reading the result.

---

## 3. Product in one screen

Self-hosted replacement for ClickUp + Slack + Notion. **Tasks and messages are one
object graph**: a message becomes a task (linked, not copied), a task's comments
*are* chat messages in a thread the item owns, `@`-mentioning a task makes a
two-way link with a live status chip, one inbox for everything. An AI assistant
with real (confirmed) write authority, reachable by Claude over MCP.

Positioning: *the self-hosted ClickUp + Slack that Claude can actually operate.*
Apache-2.0, private repo until launch. Owner: devag7 (Dev Agarwalla, IST timezone).

Non-negotiables (PROJECT.md §2): TypeScript end to end · **four containers** (app,
Postgres+pgvector, Valkey, MinIO) — a fifth required container gets redesigned ·
clean copyright · the AI never invents data · the agent runs as the user · one
command to install.

**Clean-room rule.** `kan` and `plane` (AGPL) and Huly `platform` (EPL) are design
reference only, kept outside this tree (`~/Documents/Kan-ban/`). Never copy code,
schema DDL, or "rewritten" derivatives; never put an identifier traceable to them
in this repo. CI has a provenance-guard grep job and a license job that rejects
GPL/AGPL/SSPL (LGPL `sharp`/libvips is a documented exception in `NOTICE`).

---

## 4. Architecture

```
apps/web     Next.js 15 (App Router, React 19), Tailwind v4 — UI only
apps/server  Fastify: tRPC, better-auth, WS realtime gateway, Hocuspocus (in-process),
             AI turn route, agent scheduler, automations; mounts Next as a catch-all
apps/mcp     MCP server over stdio, published as @stoop/mcp
packages/db        Drizzle schema, migrations (drizzle/), seed, migrate runner
packages/api       tRPC routers + Zod + RBAC — THE CHOKE POINT
packages/auth      better-auth config, sessions, API tokens, invitation redeem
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

- **RLS is real**: ENABLE + FORCE on every tenant table (45), app connects as the
  non-superuser role `stoop_api`. A migration refuses to run if a new tenant
  table lacks a policy. **The FORCE-RLS trap** (hit 4+ times): an unscoped query on a
  workspace-policied table silently returns zero rows. Use `withWorkspaceScope`, or
  for reads before a workspace is known, a `SECURITY DEFINER` function with a pinned
  `search_path` and EXECUTE revoked from PUBLIC (see migrations 0007, 0008).
- **Every procedure** declares `.meta({ permission, ai })` or `unscoped: { reason }`;
  `authz-matrix.test.ts` sweeps them all. Queries filter `workspaceId` and
  `isNull(deletedAt)`. Errors come from `errors.*` and are mapped to tRPC codes by a
  `typedErrors` middleware; non-AppError internals are masked (raw SQL once leaked).
  Non-members get NOT_FOUND, never FORBIDDEN.
- **Failed procedures roll back** via a `Rollback` rethrow (tRPC swallows resolver
  errors, so they used to commit).
- **Transaction ordering**: per-workspace counter table `workspace_event_seq`
  (not a SEQUENCE — `nextval` follows allocation order, not commit order). Bumped
  last before commit; events publish after commit; the client gets it in the
  `x-stoop-seq` header and fences stale reads per tab.
- **Realtime**: the socket is not a data path. Writes are tRPC/HTTP; the socket
  carries fan-out, presence, cursors, typing, huddle signalling. It authenticates by
  session cookie on upgrade (never a query-string token), checks Origin (don't
  remove it), and holds a capability, not a scope. Channel subscribes re-check
  `channel.byId` every time. Topics `stp:1:<workspaceId>:<scope>[:<id>]`.
  Event types must be `letters.letters` (validated at emit). Notification events
  carry no body.
- **Activity, notifications, inbox** are written inside the mutation's transaction.
  `recordActivity` is on every work-item write.
- **Private channels** are a query predicate (public, or a membership row with
  `leftAt` null), not RLS. Invisible ⇒ NOT_FOUND. Posting requires membership.
  Nobody edits others' messages, including owners; delete-any is moderation.
- **Docs**: Yjs + Hocuspocus in the app process, state loaded/saved through
  procedures under RLS (never a bypass connection). Rooms `<workspaceId>:<docId>`.
  TipTap 3 (`undoRedo` off so Yjs owns undo; `CollaborationCaret`).
- **AI**: tools are generated from the router (89; names `^[a-zA-Z0-9_-]{1,64}$`).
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
- **Scheduled agents / automations**: claim function with a lease and
  `FOR UPDATE SKIP LOCKED`; allowlist intersected with the user's permissions.
  Automations ignore events caused by automations (loops impossible, no chaining).
  `call_webhook`, `run_agent` refused (SSRF / spend); `auto_approve_tools` is stored
  but deliberately not honoured.
- **Huddles**: WebRTC mesh (≤6 peers), media never touches the server. Need a secure
  context (https or localhost). `STOOP_ICE_SERVERS` empty by default on
  purpose (no public STUN leak); strict networks need TURN.
- **Rate limits**: Valkey-backed, fail open, before `authed`.
  `AUTH_ATTEMPTS_PER_MINUTE` configurable. `TRUST_PROXY` defaults off.
- **Degrade, don't die**: only the DB is a hard dependency. `/api/health` returns
  200 "degraded" if S3/Valkey are down, 503 only for the DB.
- **Env contract**: a variable exists only if code reads it. It must match across
  `apps/server/src/env.ts`, `infra/docker-compose.yml`, `infra/.env.example`
  (and Helm); `env-contract.test.ts` enforces it.

---

## 5. Design system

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
- e2e tests find controls by accessible name — keep names stable when restyling.
- Screenshots: `apps/web/scripts/capture-product-shots.mjs` regenerates the
  landing page's product pictures from the seeded app.

## 6. Code conventions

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
  in-flight request (two real bugs).
- Drizzle: use `inArray`, not `= ANY(${arr})`. `exists()` does not parenthesise a
  raw `sql` fragment. A raw `sql` template can't bind a JS `Date`.
- Dates stay `YYYY-MM-DD` strings (`new Date('YYYY-MM-DD')` is UTC midnight).
- Commit messages: conventional prefix with scope (`feat(work):`, `fix(dev):`…),
  a plain-English subject saying what the user gets, and a long body explaining
  *why*. No trailer (see §2).
- Tests: prove things against real Postgres/real binaries where fakes could lie
  (fakes hid the RLS token bug, the approval-flag bug, the `exists()` bug).
  Mutation-test new checks. Never hide a flake behind a retry; find the cause.
  e2e: wait for hydration (`fillWhenReady`, `clickUntil` in fixtures).

## 7. Running it

Requirements: Node 22, pnpm 10, Docker.

```bash
pnpm install
# infra: from infra/, with the root .env
docker compose -f docker-compose.yml -f docker-compose.dev.yml --env-file ../.env up -d postgres valkey minio
pnpm build                       # seed runs dist/seed.js; web types against package dist
pnpm db:migrate
pnpm --filter @stoop/db seed
pnpm dev                         # web :3001, API :3000
```

- **Logins (dev seed only):** `dev@stoop.local` (owner) and
  `ada@stoop.local` (member), password `stoop-dev`, workspace
  "Acme Product" (`acme-product`). The seed refuses to run in production.
- Root `.env` for local dev: `APP_URL=http://localhost:3001`,
  `STOOP_API_ORIGIN=http://localhost:3000`. `APP_URL`/`BETTER_AUTH_URL` must be
  the **browser** origin. Next only installs its `/api/trpc`, `/api/auth`,
  `/api/ai`, `/api/invitations`, `/api/media` rewrites when `STOOP_API_ORIGIN` is set;
  `/api/health` is on :3000 only.
- Dev ports: Postgres 5433, Valkey 6380, MinIO 9002/9003. e2e stack: 55432 / 56379 /
  59000, app 3100/3101.
- Gates: `pnpm lint` (Biome 1.9), `pnpm typecheck`, `pnpm test`, `pnpm test:e2e`,
  `pnpm license:check`. CI jobs: Lint·Typecheck·Test, End to end, Helm chart,
  License policy, Provenance guard; Release builds multi-arch on native runners and
  smoke-tests the image; Deploy is inert until `DEPLOY_HOST`/`DEPLOY_SSH_KEY`/
  `DEPLOY_KNOWN_HOSTS` exist.

**Gotchas that cost hours:**

- Read each gate's exit code (`cmd; echo "lint=$?"`). Twice "lint ok" was printed by
  an `echo` after a failing command and CI went red.
- `biome check --write` silently skips "unsafe" fixes.
- `apps/server` loads `@stoop/api` and `@stoop/auth` from **dist**: rebuild
  them and restart after edits (`tsx watch` only watches `apps/server/src`).
- Never run `next build` while `next dev` is running (corrupts `.next`).
- `pnpm test:e2e` rewrites the tracked `apps/web/next-env.d.ts` — revert it before
  committing.
- A push to `main` cancels the running CI's e2e job. Push after the last run
  finishes; don't claim green for a cancelled run.
- Turbo strict env mode strips undeclared vars — add them to `turbo.json`.
- Stale `.tsbuildinfo` with deleted `dist/` makes `tsc --build` emit nothing.
- Fastify `maxParamLength` must stay raised (in `routerOptions`) or large tRPC
  batches fail as "not found".
- MinIO publishes no public images any more (Docker Hub, then quay.io from Oct 2026 — anonymous
  pulls get 401). Use `cgr.dev/chainguard/minio@sha256:113218d9…` (pinned digest, multi-arch, runs as
  uid 65532; the `mc ready local` health check works).
- Owner's Mac: no `timeout` command; zsh `path` variable is tied to `PATH`; never
  put the repo in an iCloud-synced folder (files become 3-second network fetches —
  why it moved from `~/Documents` to `~/Downloads`); Docker Desktop restarts via
  `/Applications/Docker.app`; disk has filled up before — check `df -h`.

## 8. Deploying

- **AWS**: `DEPLOY-AWS.md` — one EC2 (t3.small, Ubuntu 24.04), the compose stack,
  Caddy for real TLS. Amplify and App Runner were rejected: this is one process
  holding WebSockets, Hocuspocus and timers. Repo and GHCR image are private, so
  files go up by `scp` and the box needs `docker login ghcr.io` with `read:packages`.
  Not yet run by the owner.
- **Free**: Oracle Cloud Always Free ARM (in the Mac-only `docs/deploy/free.md`).
  The stack idles at ~420 MB. Render/Railway sleep, serverless can't hold sockets.
- **Helm** chart at `infra/helm/stoop` (two DB roles, migrations as a hook, no
  generated secrets so `ENCRYPTION_MASTER_KEY` survives upgrades).
- **MCP** package `@stoop/mcp@0.1.0` is published to npm; CI publishes on `v*`
  tags via trusted publishing (`RELEASING.md`).
- **Hosted mode (Cloudflare + Vercel + Supabase, $0)** — in progress, guide in
  `docs/deploy/hosted.md`, plan approved Oct 26. Self-host is unaffected; hosted
  is selected by `STOOP_MODE=hosted` (app side not built yet).
  - Done: `apps/edge` Worker — `WorkspaceHub` DO (the gateway's protocol),
    `DocRoomObject` DO (Hocuspocus wire protocol, so the editor is unchanged),
    `Ticker` DO (alarm → `/api/internal/tick`). Shared vocabulary in
    `packages/realtime`: Ed25519 tickets (`ticket.ts`), HMAC-signed app↔edge
    calls (`internal-auth.ts`), `createHttpBus`, `edge-contract.ts`; the socket
    frame schema now lives in `packages/realtime/src/protocol.ts`.
    `infra/supabase/harden.sql` (run after every migration).
  - Tests: `pnpm --filter @stoop/edge test` (Node, cores + real
    HocuspocusProvider) and `test:workerd` (real workerd via `wrangler dev`
    against a stand-in app; in CI).
  - Sockets on the edge authenticate with a first-frame ticket, not the cookie
    (the edge is another host). Needs a PROJECT.md decision-log entry.
  - Next: app side — `/api/internal/{realtime/authorize, collab/load,
    collab/save, tick}`, `realtime.ticket` / `document.collabTicket`
    procedures, Next route handler on Vercel, pooler-safe DB client
    (`prepare:false`, SSL), Postgres rate limiter, mailer, client ticket auth
    + per-workspace socket routing. Blocked on the owner pushing the Mac work.

## 9. History

| when | what |
|---|---|
| Aug 31 | Graphed the reference repos, wrote PROJECT.md, chose Apache-2.0, scaffolded |
| Aug 31–Sep 2 | Phase 1: schema (49 tables), choke point, auth, board/list/table, real RLS, install.sh, release pipeline |
| Sep 2–3 | Phase 2: realtime, ordering, gateway, collaborative docs, inbox, calendar/timeline (113–162 ms two-browser) |
| Sep 3 | Phase 3: shell, channels, messages, message→task, one thread model, search, ⌘K, DMs, reactions, files |
| Sep 3–5 | Phase 4: approvals, tool registry, BYO keys, adapters, agent loop, embeddings, assistant UI, MCP stdio, scheduled agents, automations, rate limits, security audit |
| Sep 9–11 | Ship-readiness: spend caps, authz matrix, perf indexes, npm publish, Tier A routers, Helm, huddles, Slack-parity chat, invitations, task editing, settings pages |
| Sep 11–12 | Figma Aubergine redesign, notifications, Work redesign, file previews, floating huddle, formatting, profile/sign-out/avatars, SETUP.md, dev-env fixes, AWS runbook |
| Sep 14 | Demo on localhost |
| Sep 20–21 | Mac-only: audit, restructure, Slack features, free hosting (see §1) |

## 10. Open items

- **Push the Mac's uncommitted work** (§1); the owner was asked "one commit or several
  by theme?" and never answered.
- Not built: MCP over streamable HTTP + OAuth 2.1 (needed for claude.ai
  connectors), REST/OpenAPI facade, model picker (one default per provider),
  burndown/velocity, docs site, landing page, demo video, importers (parked).
- UI gaps: Work status filter pills (need saved-view filter change); a further Work
  readability pass was asked for and not done; Office file previews (need a
  converter); huddle ends when you leave the channel; no sidebar presence dots;
  board keyboard ArrowRight needs 2–3 presses to cross a column (custom
  `coordinateGetter`); automation conditions and per-project scope are API-only.
  Slack features still missing: custom sidebar sections, "also send to channel",
  scheduling into threads, `/remind` free text, per-thread unread, custom emoji.
- Unverified: huddles with real microphones across two machines, semantic search
  with a real embeddings key, document backlinks with real data.
- Watch: flaky `assistant.spec.ts:110` (hydration race).
- Decisions waiting on the owner: comment policy (anyone who can see a task can
  comment), dark-mode shadow contradiction (`packages/ui/README.md` vs `tokens.css`),
  whether `PRODUCT.md`/`DESIGN.md` stay tracked (DESIGN.md is stale).
- Owner's chores: rotate `BETTER_AUTH_SECRET` (low-entropy locally), run the AWS or
  Oracle deploy, upload `project-structure-conventions.skill`, re-test `install.sh`
  on fresh Ubuntu/Debian/macOS, bump GitHub Actions off Node 20 when v5 tags exist.
- `session.activeWorkspaceId` is never written.
- `workspace.removeMember` never publishes on `topics.membership`, so a removed
  person's open socket is not cut off (both gateways handle the event; nothing
  sends it).
- Self sign-up cannot complete anywhere: `requireEmailVerification: true` and no
  mailer is wired (`SMTP_*` parsed, unused). People join by invitation.
