# Stoop — working context for Claude

Read this first. `docs/PROJECT.md` is the spec and wins on product questions;
this file is what was learned building it (Aug 31 – Oct 27, 2026), so a new
session does not relearn it the hard way. Keep it current: when something here
stops being true, fix this file in the same commit.

---

## 1. Where things stand (Dec 2, 2026)

**Stoop** (`stoop.devshipit.com`, realtime edge `stoop-rt.devshipit.com`) is an
open-source, cheaper Slack. It was SprintWire, a self-hosted ClickUp + Slack,
until the pivot on Oct 26. The full plan is
`/root/.claude/plans/now-based-on-the-rustling-giraffe.md` in the session that
made it; `docs/PROJECT.md` §phases has the durable version.

**Merged to `main`** (PR #1, merge `3c23b60`):
- Phase 0: the Sep 20–21 Mac work (see §9).
- Phase 1: all task/project management removed (24 tables, 14 routers, the
  web board/list/timeline/calendar, the old automation engine, the outbound
  `webhooks` table); a **fresh migration baseline** — `0000_extensions`
  (custom), `0001_initial_schema` (generated), `0002_row_level_security`
  (custom: roles, one policy per tenant table, members self-visibility, the
  guard, every SECURITY DEFINER function). No upgrade path from the old schema,
  on purpose. Every new workspace gets **#general**; accepting an invitation
  joins the default channels (`packages/db/src/default-channels.ts`). Chat seed.
  MCP prompts are chat ones (catch_up, channel_digest, find_decision,
  draft_reply). Rename SprintWire → Stoop everywhere.
- Design: brownstone/brick tokens, Geist + Bricolage, Phosphor icons,
  `DESIGN.md`; Slack-level polish of every chat screen.
- Public pages (only when `STOOP_EDITION=cloud`, `lib/edition.ts`; self-host is
  the default): landing, pricing, `/slack-alternative`, self-host, contact,
  legal. SEO/GEO/AEO: `lib/site.ts` `PUBLIC_PAGES` drives the sitemap,
  `llms.txt`, Markdown versions (`/x.md` and `Accept: text/markdown`), breadcrumbs
  and every `<head>`; everything else is `noindex`; JSON-LD graph in
  `lib/json-ld.ts`; page copy in `lib/content/`. Analytics: Vercel Web Analytics
  (cookieless) + GA4 after consent (`GA_MEASUREMENT_ID`), public pages only.
- Phase 1e docs (PR #2, `62b423f`).
- Phase 2 (PR #3, merge `739bc70`): sign-in through GoTrue (Supabase Auth),
  email over SMTP, first owner by setup link, invitations / sign-in links /
  password reset / address change by email, better-auth removed. Details in §7.
- Built for later phases, not wired in yet: `packages/shared/src/plans.ts`,
  `packages/billing` (Razorpay).

**Phase 3 is merged** (PR #5, merge `538a83f`; CI port fix PR #6, `2749c5c`):
the hosted edition, built and tested end to end in CI (details in §8).

**The first deploy (Nov 19 – Dec 2): live on `stoop.devshipit.com` since Dec 2.**
- **Supabase** project `hveaapcoxdtudlxzcmhz` ("Stoop", Mumbai, Postgres 17
  GA; an earlier OrioleDB-alpha project was deleted: OrioleDB tables allow
  only B-tree indexes, and our GIN/HNSW indexes need heap). `init.sql`, all
  10 migrations (ledger `public.__drizzle_migrations`) and `harden.sql` were
  applied by the owner from the Mac. Verified through the connector: RLS
  forced on every tenant table, `stoop_api` not superuser/BYPASSRLS, auth
  triggers bound, anon/authenticated have no grants, ES256 signing keys.
  Never apply migrations with the connector's `apply_migration`: it skips
  the drizzle ledger and the next `migrate.js` would re-run everything.
- **Cloudflare** account `ecfbb26a5dcddc8c7d8a9add747e5e17`, zone
  `devshipit.com` `27273cdb5f182aec03305a23ef8e9be5`: R2 bucket `stoop` with
  CORS for the domain and `stoop-gilt.vercel.app`; Worker `stoop-edge` live
  on `https://stoop-rt.devshipit.com` (custom domain; fallback
  `stoop-edge.devagarwalla2016.workers.dev`), origins = the domain plus the
  Vercel address. A Cloudflare API token is a network secret on the Default
  cloud environment (`api.cloudflare.com`), so sessions can call the API and
  run `wrangler` with `CLOUDFLARE_API_TOKEN=proxy-injected`.
- **Domain**: CNAME `stoop` → `d07b2c8889bf5150.vercel-dns-017.com` (proxy
  off) is live; Vercel reports it correctly configured. The owner chose to go
  straight to the domain (Nov 30), overriding the Oct 27 "test first" rule.
- **Vercel** project `stoop` (`prj_phKizPXw7Eu4MIxXBJr5DquDkYEn`, team
  `devagarwalla2004-6429s-projects`): every non-secret setting is in (incl.
  `APP_URL`/`EDGE_URL` on the domains), region `bom1`, Node 22, Vercel
  login on every URL except the custom domain.
- **Secrets**: set by the owner with `node scripts/hosted-setup.mjs` on the
  Mac (Dec 2): 9 sensitive Vercel settings, the Supabase secret key and Auth
  settings (Resend SMTP, templates, Site URL), the app role password, the
  Worker secret and ticket key. `/api/health` reports ok on every check.
- **Verified live (Dec 2, Playwright from a cloud session)**: sign-up with
  real email, workspace, invite and accept, two-browser chat (1–2 s),
  document co-editing, upload to R2, a scheduled message sent on time.
  PR #13 (drawer navigation, 👍 in notifications, delete confirmation,
  failures that say why) checked live Dec 3: 14 of 14 on a Pixel 7.
  The QA test data was then deleted (Dec 3, owner's go-ahead): workspace
  "QA Live", its organization, both `auth.users` rows, all 12 R2 objects.
  Later live checks need new accounts (sign-up through a real mailbox).
- **Keeping it running** (Dec 3, owner's choices): merges that change
  `packages/db/drizzle/` are applied by the Migrate workflow once the owner
  sets `MIGRATION_DATABASE_URL` (docs/deploy/hosted.md, "Keeping it
  running"); downtime alerts are the owner's UptimeRobot monitors on
  `/api/health` (keyword `"status":"ok"`) and the edge `/health`; **no
  backups, by the owner's choice** (Supabase free has none downloadable).
  Supabase never pauses for inactivity: the Ticker asks the app for due work
  at least once a minute, and that queries the database.
- **Found live and fixed**: other people saw an uploaded file only after a
  reload (`message.attached`, PR #7); the sign-in page asked `/api/setup`
  hosted (PR #7); Enter right after attaching a file did nothing, Enter
  while a message was sending was dropped (PR #8), then split words typed
  in between across two messages (fixed after PR #8: each Enter queues a
  snapshot of the box); failed edge publishes were never logged (PR #8).
  Dec 3: live updates were dropped by the client's echo fence (PR #10);
  phone work (PRs #11, #12: tap to act on a message, Back closes panels,
  Enter is a new line on touch, layout at phone and tablet widths, a
  `mobile-chrome` Playwright project). Checked live after #12: picking
  another channel in the phone drawer closed it and stayed put (closing
  went `history.back()` before Next changed the address, cancelling the
  navigation; `useBackToClose` now holds panel links until its entry is
  off). Also from that check: reaction notifications read `:thumbsup:`.
- **Dec 3 batch (PR #14, merge `3a1999b`, live)**, each with a test that fails on
  the old code: thread replies can be reacted to, edited and deleted;
  a sent message shows as "Sending…" at once (`Composer`
  `onPendingChange` → `MessageList` `pending`; a failure still puts the
  words back in the box, no Retry bubble); on touch the tapped message's
  toolbar sits under it and tap targets are 40px (`pointer-coarse:`,
  chips 32px); the bookmark form no longer steals focus per keystroke
  (an inline ref callback runs every render: use `useCallback`); day
  dividers split a run at midnight; `text-muted` is a *background*
  token, never text (`lib/design-tokens.test.ts`). Full e2e 112/112.
  Checked live Dec 3 on `3a1999b`: 14 of 14 (desktop and Pixel 7; B saw a
  thread reply's reaction in 1.4 s; the search-index note reads 5.35:1).
  That check found a root still saying "2 replies" after a reply was
  deleted: `message.remove` now lowers the root's `replyCount` (the
  channel's and thread's counters stay; they order a conversation).
  QA data (workspace qa-live, 2 accounts) awaits deletion. Resend has the `qa+a@`/`qa+b@`
  addresses on its suppression list (bounces, Dec 2), so their
  confirmation emails never send: new QA accounts are confirmed with
  `update auth.users set email_confirmed_at = now()` through the
  connector, or use other addresses.
- **Migrations 0010/0011 are not applied in production** (ledger at 10
  rows on Dec 3, after PR #14's merge): `MIGRATION_DATABASE_URL` is not
  set, so the Migrate workflow does nothing. Both are additive and the
  code does not depend on them. Once the owner sets the secret, run
  Actions → Migrate → "Run workflow" on `main`, then check the ledger
  reads 12.
- **Known, open**: React #418 (hydration mismatch) on the live `/sign-in`
  page itself, in 1 of 4 to 1 of 2 fresh loads. Not dates or time zones:
  React's component stack (read by patching only React's live chunk) is a
  `div` under Next's `InnerLayoutRouter`, the `(auth)` layout's first
  element. Live and local production HTML and RSC payload are identical,
  and no local build reproduces it (dev or prod, hosted env or not, fast
  or throttled), so it depends on Vercel's delivery. Measured Dec 3 (fresh
  loads): production 4–10 in 20; branch preview with production's public
  env 3 in 60 on Next 15.5.29 (the bump did not fix it) and 2 in 60 with a
  Suspense boundary around the (auth) page (no effect, reverted). Harmless
  to people: React discards the server HTML and renders the page in the
  browser within about a second; only text typed in that second could be
  cleared. Next ideas: Next 16 on a preview, or drop one provider at a time
  from `app/providers.tsx` on a preview. Measure on a branch preview
  (branch-scoped Preview vars exist for `claude/clever-dirac-hqkfqs`) with
  many loads before claiming any fix (the four branch-scoped Preview vars
  for `claude/clever-dirac-hqkfqs` are to be deleted by the owner in the
  dashboard: the Vercel connector cannot delete env vars). Vercel's bot
  mitigation challenges `curl` after heavy test traffic; browsers pass.
  The connector cannot read the Firewall (404, access denied), so whether
  verified crawlers are challenged is for the owner to check there.
  Supabase advisors (Dec 3): the 7 unindexed FKs (0010) and the 23
  per-row `current_setting()` policies (0011, now `(select …)`) are fixed
  in code, applied in production once the Migrate workflow runs (above); `unused_index`
  (69) is only the absence of traffic.
- The repository is now `devag7/Stoop`: `git push` works, but cloud
  sessions get 403 from the GitHub API for it, so the owner opens PRs and
  CI results cannot be read from a session.
- Search Console: the sitemap was submitted (Dec 2) on the `devshipit.com`
  Domain property; IndexNow pinged.

- **Motion pass (Dec 11, on `claude/clever-dirac-hqkfqs`, not merged yet)**:
  asked for from another chat ("better than Slack": design-psychology
  principles, more animation, inside DESIGN.md's motion tokens). Rules in
  DESIGN.md "Motion". `motion@14.14.0` (MIT) is installed, and
  `LazyMotion domMax` + `MotionConfig reducedMotion="user"` are in
  `app/providers.tsx`; the values are in `lib/motion.ts`.
  `lib/motion.test.ts` guards against drift from `tokens.css`, durations
  over 300 ms, and loops outside an allowlist.
  - Only what arrives or changes after the page settles moves:
    `arrivedAfter` in `MessageList`, and `useIsNews()` (`lib/use-news.ts`,
    1.5 s after load) for badges.
  - New: "Jump to latest" (someone else's message no longer pulls a reader
    who has scrolled up); optimistic done/remove in Saved.
  - `e2e/specs/motion.spec.ts` covers arrival, the jump pill, Cmd K and
    reduced motion. It calls `page.emulateMedia`, because
    `test.use({ reducedMotion })` did not reach the page in this suite.
  - Release fix in the same branch: the image name is lowercased
    (`${GITHUB_REPOSITORY,,}`) because `ghcr.io/devag7/Stoop` was
    refused after the rename.
- **Second pass (Dec 11, same branch, not merged yet)**, asked for from the
  same chat ("nothing missed, no compromises"):
  - the hover toolbar shows the 4 most-used actions; ⋯ ("More actions")
    holds every other one, with the same accessible names;
  - the landing page plays a short typed-out conversation (once, still
    under reduced motion, readable without JS);
  - every text colour reads at AA in both themes (`lib/contrast.test.ts`
    measures them from `tokens.css`; filled red controls use
    `danger-solid`);
  - keyboard: `?` or mod+/ opens the shortcuts sheet (also in the user
    menu), Alt+↑/↓ walks the sidebar (with Shift: unread only), Escape
    closes a thread, focus goes into a thread and comes back;
  - every list screen has a skeleton in its own shape, an empty state, and
    a "Couldn't load … / Try again" state (`lib/list-state.ts`,
    `LoadFailed`, `ListSkeleton`);
  - overlays take focus and return it (`lib/use-popover.ts` for popovers,
    native `<dialog>` for the shortcuts sheet and Cmd K); the @ and /
    pickers are listboxes with `aria-activedescendant`;
  - phones: `viewport-fit=cover` with safe-area padding on every edge,
    notifications under the top bar, and swipe to close the drawer (left),
    the thread (right) and the file preview (down; sideways pages)
    (`lib/use-swipe.ts`, touch only).
**Next:** Phase 4 after the owner confirms. Android (Expo, as in Jantahr 2.0) is Phase 7.

Agent Reach is installed per container, not in the repo
(`uv tool install https://github.com/Panniantong/Agent-Reach/releases/latest/download/agent-reach.zip`).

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
- **No previews of links anywhere** (titles only; the server never fetches
  bookmark URLs). The old "no document creation in the web UI" rule was
  overridden by the pivot: docs will be created in the UI (Phase 4).
- **Out of scope until launch and demand**: importers (Slack), outbound
  webhooks. Inbound Razorpay webhooks are allowed (billing, Phase 5).
- **Nothing goes on `stoop.devshipit.com` until sign-in and chat work in the
  cloud** (Oct 27). SEO work happens in code before that.
- **AI crawlers, training ones included, are allowed** on the public pages, and
  analytics run only there: Vercel Web Analytics, and GA4 after consent (Oct 27).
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

Open-source team chat: a cheaper Slack you can also host yourself. Channels,
threads, DMs, reactions, files, search, one activity inbox, huddles (voice and
screen share, no camera yet), collaborative docs, saved messages with reminders,
scheduled messages, and an AI assistant with real (confirmed) write authority,
reachable by Claude over MCP. Hosted plans Free / Pro $4 (₹349) / Business $8
(₹699) per person per month, 20% off yearly (`packages/shared/src/plans.ts`);
self-hosted is free with every limit off. Paid plans are not on sale and no plan
limit is enforced yet, so since Dec 24 the public pages show Pro and Business
only as planned prices, offer Free alone, and do not mention workflows.

Positioning: *team chat, without the Slack bill.* Apache-2.0, private repo
until launch (to be renamed `devag7/stoop`). Owner: devag7 (Dev Agarwalla, IST
timezone). His other product, Jantahr (`jantahr.devshipit.com`, AGPL), is the
model for billing, the landing page and the Android app; port patterns, not
code, unless the file's git authors are all the owner.

Non-negotiables (PROJECT.md §2): TypeScript end to end · **four containers** (app,
Postgres+pgvector, GoTrue, MinIO; Valkey optional since Oct 28) — a fifth required container gets redesigned ·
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
docker compose -f docker-compose.yml -f docker-compose.dev.yml --env-file ../.env up -d postgres minio auth mailpit
pnpm build                       # seed runs dist/seed.js; web types against package dist
pnpm db:migrate
pnpm --filter @stoop/db seed
pnpm dev                         # web :3001, API :3000
```

- **Logins (dev seed only):** `dev@stoop.local` (owner) and
  `ada@stoop.local` (member), password `stoop-dev-pass`, workspace
  "Acme Product" (`acme-product`). The seed refuses to run in production.
- Root `.env` for local dev: `APP_URL=http://localhost:3001`,
  `STOOP_API_ORIGIN=http://localhost:3000`, `AUTH_JWT_SECRET` (the same value
  GoTrue gets), `AUTH_INTERNAL_URL=http://127.0.0.1:9999`. GoTrue reads
  `APP_URL` from the same file, and its issuer must be `APP_URL/auth/v1`.
  Dev mail lands in Mailpit (http://localhost:8025). The seed creates its two
  accounts through GoTrue's admin API, so GoTrue must be up. `APP_URL` must be
  the **browser** origin. Next only installs its `/api/trpc`,
  `/api/ai`, `/api/invitations`, `/api/media`, `/api/setup`, `/api/sign-in`, `/auth/v1` rewrites when `STOOP_API_ORIGIN` is set;
  `/api/health` is on :3000 only.
- Dev ports: Postgres 5433, MinIO 9002/9003 (Valkey 6380 only if you start it
  and set `VALKEY_URL`). e2e stack: Postgres 55432, MinIO 59000, GoTrue 59999,
  Mailpit 51025 (SMTP) / 58025 (API), app 3100/3101; it runs without Valkey,
  the default self-host shape. The fresh-install stack (`E2E_FRESH=1`):
  Postgres 55442, MinIO 59010, GoTrue 59989, Mailpit 51035/58035, app 3110/3111.
  The hosted stack (`E2E_HOSTED=1`, `test:e2e:hosted`): see §8.
- **Sign-in (Phase 2, done Oct 30):** GoTrue (`supabase/auth`, pinned digest)
  owns accounts in the `auth` schema; `infra/postgres/auth-init.sql` makes its
  role (`supabase_auth_admin`, password `AUTH_DB_PASSWORD`) and schema, and
  the base compose now refuses to start Postgres without that password.
  Migration `0003` keeps `public.users` in step through triggers on
  `auth.users`, bound by `runMigrations` after every run (GoTrue may start
  after the app); since `0005` that run also creates any missing profile. `auth-profile.integration.test.ts` needs a real GoTrue:
  `TEST_GOTRUE_URL` + `TEST_GOTRUE_JWT_SECRET` (CI starts one; locally run the
  image with `--network host` against the test database after applying
  `auth-init.sql`; GoTrue tokens carry no issuer unless `GOTRUE_JWT_ISSUER`
  is set, and the verifier requires `APP_URL/auth/v1`). It skips loudly
  without them. Server side (step 3): `AUTH_JWT_SECRET` + `AUTH_INTERNAL_URL`
  (self-host) or `SUPABASE_URL` + `SUPABASE_SECRET_KEY` (hosted) turn it on;
  `resolveActor` reads an `stp_` bearer token, else the `sb-stoop-auth-token` cookie,
  sockets also call `stoop_auth_session_alive`, `packages/server-core/src/sign-in.ts`
  picks the mode, and `apps/server/src/sign-in.ts` proxies `/auth/v1/*` to GoTrue (never `/admin`, cookies stripped, caller IP in
  `X-Stoop-Client-Ip` for GoTrue's rate limits).
  Step 4: the web signs in through GoTrue only (`lib/auth-client.ts`,
  `@supabase/ssr` with the fixed cookie name; runtime `AuthConfig` from the
  root layout, page origin on self-host); `/auth/callback` (PKCE, in the
  browser) and `/auth/confirm` (token hash); `middleware.ts` guards `/w`;
  tRPC waits for `whenAuthReady()`. Invitation redeem creates the account
  through the GoTrue admin API. Compose has the `auth` service, started by
  `infra/auth/entrypoint.sh` (sign-up only with SMTP; providers only with both
  halves; email links under `/auth/v1/verify`, which GoTrue gets wrong by
  default). Mail settings are `SMTP_HOST/PORT/USER/PASSWORD` and
  `MAIL_FROM_ADDRESS/NAME` (the old `SMTP_URL`/`SMTP_FROM` are gone).
  `restore.sh` runs `postgres/auth-owner.sql`, because a `--no-owner` restore
  would leave GoTrue unable to read its own tables. e2e: accounts via the admin
  API, sessions via `e2e/auth.ts` (`signInContext`; cookie chunked like
  `@supabase/ssr`), sign-up through Mailpit.
  Step 5: first owner by setup link: `packages/auth/src/setup.ts` (token =
  HMAC of `stoop:first-owner:v1` under `AUTH_JWT_SECRET`, first 32 base64url
  characters; `install.sh` derives the same with openssl, and a test pins the
  two), `apps/server/src/setup.ts` (`GET /api/setup`, `POST /api/setup/owner`,
  self-host only, advisory lock, 403/410), the boot log line, and the `/setup` page.
  `pnpm --filter @stoop/web test:e2e:fresh` runs `e2e/fresh/` on a second
  stack (`E2E_FRESH=1`: own ports, emptied first, no SMTP), as CI does.
  Step 6: the app emails invitations when `SMTP_HOST` + `MAIL_FROM_ADDRESS`
  are set (`server.ts` builds the mailer, `ctx.mailer`/`ctx.appUrl`;
  templates via `@stoop/mail/templates`, so `@stoop/api` never loads
  nodemailer). `invitation.list` returns `sendsEmail` and People says which
  applies; the link is always shown too. The main e2e stack sends to Mailpit
  (the collaboration spec reads the invitation there), the fresh one does not.
  Dev: root `.env` `SMTP_HOST=127.0.0.1`, `SMTP_PORT=1025`.
  Step 7: sign-in link (`signIn.link`, existing accounts only; `otp_disabled`
  answered as sent), `/forgot-password`, `/reset-password` (form only for a
  session whose token has `amr: recovery`, `lib/auth/recovery.ts`), and
  Profile's "Email and password" (`AccountSecurity.tsx`; current password
  checked with a throwaway grant). Every email link carries `flow=` so
  `/auth/callback` says the right thing when opened in another browser
  (`lib/auth/callback.ts`). `GET /api/sign-in/options` → `{ email }` hides
  what can't arrive. Subjects, one-hour links and secure email change are
  defaults in `infra/auth/entrypoint.sh` (all stacks). GoTrue facts from the
  spike: one email per address per minute (e2e sets 1s), a password change
  ends every other session, an address change needs both links. No-email
  reset is the SQL in SETUP.md, tested in `auth-profile.integration.test.ts`.
  Step 8 (Oct 30): better-auth removed (code, `/api/auth`, `BETTER_AUTH_*`,
  tables dropped by generated `0006`; `users.email_verified` stays). No
  sign-in server configured = API tokens only, warned at boot. The Helm chart
  has no GoTrue until Phase 6 and says so. `AUTH_ATTEMPTS_PER_MINUTE` now sets
  the server's own limiter (tokens, setup link, redeem). Hosted email templates
  in `infra/supabase/templates/` (`hosted.md` step 5). Tests share one
  database and one GoTrue across packages running at once: never mutate
  shared state like triggers in a test (a dropped trigger broke other
  packages' sign-ups, Oct 30).
- **Valkey is optional** (Oct 28). Without `VALKEY_URL` the server uses
  `createInProcessValkey` (`packages/realtime/src/memory-store.ts`) for
  presence, huddles, the bus and the relay, and `createMemoryRateLimiter`;
  `/api/health` reports `realtime: in-process`. Correct for one replica only;
  more than one needs Valkey (compose profile `valkey`).
- Database suites locally (they skip without `DATABASE_URL`): with the
  e2e stack up, `docker exec stoop-e2e-postgres-1 psql -U stoop -d
  stoop_e2e -c "create database stoop_test"`, pipe
  `infra/postgres/auth-init.sql` into it with `-v AUTH_DB_PASSWORD=x`,
  then `DATABASE_URL=postgres://stoop:stoop_e2e@127.0.0.1:55432/stoop_test`
  for `pnpm db:migrate` and `pnpm test`. Docker Hub rate-limits cloud
  containers (429): `{"registry-mirrors":["https://mirror.gcr.io"]}` in
  `/etc/docker/daemon.json` and a dockerd restart pulls through Google.
- Gates: `pnpm lint` (Biome 1.9), `pnpm typecheck`, `pnpm test`, `pnpm test:e2e`,
  `pnpm license:check`. CI jobs: Lint·Typecheck·Test (which also reruns the database
  suites through PgBouncer in transaction mode, `.github/pgbouncer/`, with migrations on
  `TEST_MIGRATION_DATABASE_URL`), End to end, Helm chart,
  License policy, Provenance guard; Release builds multi-arch on native runners and
  smoke-tests the image; Deploy is inert until `DEPLOY_HOST`/`DEPLOY_SSH_KEY`/
  `DEPLOY_KNOWN_HOSTS` exist.

**Gotchas that cost hours:**

- Read each gate's exit code (`cmd; echo "lint=$?"`). Twice "lint ok" was printed by
  an `echo` after a failing command and CI went red.
- `biome check --write` silently skips "unsafe" fixes.
- `apps/server` loads `@stoop/api`, `@stoop/auth` and `@stoop/server-core` from
  **dist**: rebuild them and restart after edits (`tsx watch` only watches `apps/server/src`).
- Never run `next build` while `next dev` is running (corrupts `.next`).
- `apps/web/next.config.ts` must import nothing local. Next resolves a local
  `.ts` import there only when the process runs from `apps/web`; the image
  runs the server from `/app`, and every image from Oct 27 to 30 crashed on
  boot with "Cannot find module './lib/markdown-pages'". Vercel and e2e run
  from `apps/web`, so only Release's smoke test saw it. Guarded by
  `apps/server/src/web.test.ts` and `apps/web/lib/next-config.test.ts`.
- Release (image build + smoke test) runs only on `main`, never on PRs:
  read it after every merge.
- `pnpm test:e2e` rewrites the tracked `apps/web/next-env.d.ts` — revert it before
  committing.
- e2e stack ports (51025–59999) sit inside Linux's ephemeral range, so an
  outgoing connection can hold one when a stack starts ("address already in
  use"; failed the fresh suite on `main`, Nov 19). CI reserves them
  (`E2E_RESERVED_PORTS` in ci.yml); `apps/web/lib/e2e-ports.test.ts` fails if a
  new stack port is not covered.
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

- **AWS**: `docs/deploy/aws.md` — one EC2 (t3.small, Ubuntu 24.04), the compose stack,
  Caddy for real TLS. Amplify and App Runner were rejected: this is one process
  holding WebSockets, Hocuspocus and timers. Repo and GHCR image are private, so
  files go up by `scp` and the box needs `docker login ghcr.io` with `read:packages`.
  Not yet run by the owner.
- **Free**: Oracle Cloud Always Free ARM (`docs/deploy/free.md`).
  The stack idles at ~420 MB. Render/Railway sleep, serverless can't hold sockets.
- **Hosted migrations**: `.github/workflows/migrate.yml` on `main` (paths
  `packages/db/drizzle/**`, `migrate.ts`, `harden.sql`) or by hand: Postgres
  17 client, a `pg_dump` snapshot as a 14-day artifact (private repo only),
  `migrate.js`, then `harden.sql` (must print its "verified" line). Inert
  without the `MIGRATION_DATABASE_URL` secret (session pooler, `postgres`).
  Migrations must be additive: Vercel deploys the same merge alongside.
- **Helm** chart at `infra/helm/stoop` (two DB roles, migrations as a hook, no
  generated secrets so `ENCRYPTION_MASTER_KEY` survives upgrades).
- **MCP**: the old name `@sprintwire/mcp@0.1.0` is on npm; `@stoop/mcp` is not
  published yet (needs the owner's npm login; then deprecate the old one). CI
  publishes on `v*` tags via trusted publishing (`docs/releasing.md`).
- **Hosted mode (Cloudflare + Vercel + Supabase, $0)** — built in Phase 3,
  first deploy pending; runbook `docs/deploy/hosted.md` (env table, Jantahr-style
  domain, `VERCEL_PROTECTION_BYPASS` for the Worker while the project has its
  login screen, Supabase asymmetric keys, known limits). Self-host is
  unaffected. The public pages are switched on by `STOOP_EDITION=cloud`.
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
    (the edge is another host); recorded in the PROJECT.md decision log.
  - Done in Phase 3 so far: `server-core`, pooler-safe client, shared rate
    limits, tickets, the internal endpoints, the job clock, and the API inside
    Next: `apps/web/app/api/[...path]/route.ts` → `lib/hosted-api.ts`, inert
    (404, server never loaded) unless `STOOP_HOSTED=true`; then
    `@stoop/server-core/hosted` (`createHostedApp`, `loadHostedEnv`) builds
    everything once per instance. Hosted settings on top of the shared ones:
    `STOOP_HOSTED`, `EDGE_URL`, `EDGE_INTERNAL_KEY`, `EDGE_TICKET_PRIVATE_KEY`
    (they are not in `.env.example`: self-host never reads them). Only
    `x-real-ip` is trusted there (`trustedRequest` drops `cf-connecting-ip`
    and `x-forwarded-for`, which a client can set on Vercel). Not served
    hosted: `/api/setup*`, `/auth/v1` (browsers go to Supabase). `server-core`
    is in `serverExternalPackages`, so Next does not bundle it. S3 checksums
    are `WHEN_REQUIRED` everywhere (R2 refuses SDK checksums on presigned PUTs).
  - The browser side (step 8): `realtimeConfigFromEnv` (root layout →
    `Providers` → `RealtimeProvider edgeUrl`, read per request) is
    `{edgeUrl}` only with `STOOP_HOSTED=true` and `EDGE_URL`. Hosted,
    `lib/realtime/routed.ts` holds one ticketed socket per workspace
    (`/realtime?ws=`; topic → workspace from `stp:1:<ws>:`), each a
    `createRealtimeClient` with `authenticate`: ticket first frame, nothing
    else until `ready`, 4401 → new ticket, 4403 → stop and a `revoked`
    error. `DocumentEditor` uses `/collab?room=<ws>:<doc>` with a
    `realtime.collabTicket` token and rebuilds the provider after a refusal
    (≤ 5, then "Can't connect"); the count resets on `onSynced`, not on
    `connected` (that fires before authentication). `RealtimeProvider`'s
    context memo must include the forced re-render, or a client that stays
    `closed` until first use is never handed to anyone.
  - Step 9, the whole e2e suite in hosted mode (`pnpm --filter @stoop/web
    test:e2e:hosted`, CI job "End to end (hosted)"): `next build` + `next
    start` with `STOOP_HOSTED`, Postgres behind PgBouncer (transaction
    mode), GoTrue signing with a per-run ES256 key behind
    `e2e/hosted/gateway.mjs` (Supabase's `/auth/v1` front: secret key →
    service token, CORS, client IP), MinIO for R2 (bucket made by the stack
    script), and the Worker in `wrangler dev`. Ports: Postgres 55452,
    PgBouncer 55453, MinIO 59020, GoTrue 59979, gateway 59978, Mailpit
    51045/58045, web 3121, edge 3122. Self-host-only specs are left out in
    `playwright.hosted.config.ts` (on each project: a project's own
    `testIgnore` replaces the top-level one) or `test.skip(HOSTED, why)`.
  - What it found, all fixed: (1) a signed-out session could still get a
    ticket for up to an hour, so tickets now require a live session
    (`createTicketIssuer({ isLive })`); (2) nothing woke the edge's clock,
    so `ctx.wake(at)` (`lib/wake.ts`, after commit) pokes the Ticker when a
    message or reminder is scheduled; (3) a change committed between a
    view's first read and its subscription being live was lost, so
    `subscribe(topic, listener, onLive)` / `useTopic(…, onLive)` reads again
    on each `ack` (also after reconnects); (4) that liveness check first ran
    on the shared pool from inside a procedure and deadlocked the
    three-connection hosted pool.
  - Step 10 (Nov 18): the docs, and `workspace.removeMember` now emits
    `member.removed` on `topics.membership`, so both socket servers cut the
    removed person off at once (it had been an open item since Phase 1).
  - Next: the Phase 3 PR, then the first deploy.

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
| Sep 20–21 | Mac work: audit, feature folders, Slack features (message menu, reminders, scheduled messages, slash commands, search modifiers, Threads page), free hosting guide |
| Oct 25–26 | Cloud: `apps/edge` Worker, tickets, `harden.sql`, plans, billing and mail packages; the pivot to Stoop approved |
| Oct 26–27 | Phase 0 merge; Phase 1 (task management removed, fresh baseline, chat seed, rename); design system and chat polish; landing and legal pages; SEO/GEO/AEO; analytics; PR #1 merged to `main` |
| Oct 28 | Phase 1e docs merged (PR #2) |
| Oct 28–30 | Phase 2: Valkey optional, GoTrue sign-in, first-owner setup link, email (invitations, sign-in links, reset, address change), better-auth removed; PR #3 merged to `main`; release image fixed (it had not started since Oct 27) |
| Oct 30 – Nov 18 | Phase 3: `server-core`, pooler + Postgres limits, edge tickets, internal endpoints and job clock, the API inside Next, the browser on the edge, the whole e2e suite in hosted mode (it found a ticket-after-sign-out hole, a pool deadlock, unsent scheduled messages, and changes lost while subscribing); `stoop.devshipit.com` attached in Vercel |
| Nov 19 – Dec 2 | First deploy: Supabase (Postgres 17), R2, the edge Worker, Vercel, the domain; `hosted-setup.mjs`; live on `stoop.devshipit.com`, verified in a browser; fixes found live (PRs #7, #8 and after) |

## 10. Open items

- Not built: MCP over streamable HTTP + OAuth 2.1 (needed for claude.ai
  connectors), REST/OpenAPI facade, model picker (one default per provider),
  docs site, demo video, Slack importer (parked), camera video in huddles.
- UI gaps: Office file previews (need a converter); huddle ends when you leave
  the channel. Slack features still missing: custom sidebar sections, "also
  send to channel", scheduling into threads, `/remind` free text, per-thread
  unread, custom emoji.
- Launch-day items (owner): GA4 property "Stoop" and its `G-` ID; repo rename
  `sprintwire` → `stoop` (install command and `SAME_AS` in `lib/json-ld.ts`
  expect it); postal address for `POSTAL_ADDRESS` in `lib/marketing.ts`
  (Razorpay asks); legal review of the terms/privacy/refund pages; run
  `scripts/hosted-setup.mjs` (see §1); re-add Jantahr's two Razorpay
  secrets in Vercel as Sensitive.
- Unverified: huddles with real microphones across two machines, semantic search
  with a real embeddings key, document backlinks with real data.
- Decisions waiting on the owner: whether the PR attribution footer is wanted.
- Owner's chores: run the AWS or
  Oracle deploy, upload `project-structure-conventions.skill`, re-test `install.sh`
  on fresh Ubuntu/Debian/macOS, bump GitHub Actions off Node 20 when v5 tags exist.
- `session.activeWorkspaceId` is never written.
