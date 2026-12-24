# Stoop — Project Truth File

> **An open-source Slack alternative.**
> Channels, threads, DMs, huddles, shared docs and an AI assistant in one team chat.
> Cheaper than Slack when we host it, free when you host it yourself.

| | |
|---|---|
| **Status** | Pivot in progress. Phase 1e (docs rewrite) of the plan in §11 |
| **Address** | `stoop.devshipit.com` (app), `stoop-rt.devshipit.com` (realtime edge). Not live yet |
| **Repo** | Private until launch, public at launch |
| **License** | Apache-2.0 |
| **Editions** | Self-host (the default, free) and cloud (`STOOP_EDITION=cloud`) |
| **Self-host footprint** | 4 containers |

This file is the single source of truth on product questions. If code and this
document disagree, one of them is a bug. Update this file in the same PR that
changes the behaviour it describes.

Until October 26, 2026 the product was **SprintWire**, a self-hosted ClickUp +
Slack + Notion. That product is retired. Its decisions stay in the log (§16) as
history; everything else here describes Stoop.

---

## 1. Thesis

### What it is

A team chat app: channels, DMs, threads, reactions, files, search, huddles,
collaborative docs, saved items with reminders, and an AI assistant that can act
for you once you say yes. Claude can work in a workspace over MCP (§8).

It comes two ways:

- **Cloud**, at `stoop.devshipit.com`: Free, Pro and Business plans (§9).
- **Self-host**: the same Apache-2.0 code, one install command, every plan limit
  switched off, no bill.

### Who it is for

Small and mid-sized teams that live in Slack and find it expensive, or that want
to own their chat history. Slack charges per person per month; Stoop Pro costs
$4 (₹349) and Business $8 (₹699).

### Why someone switches

1. **Price.** Roughly half of Slack's paid plans, with no feature held back on
   self-host.
2. **Open source and self-hostable.** Your server, your data, no call home.
3. **An assistant with real authority, and Claude over MCP.** It reads your
   channels and docs through the same permission checks you do, and every write
   waits for your approval (§7).

### What we are explicitly not building

- **No task or project management.** Boards, sprints, work items, goals and
  intake were removed on purpose (decision 15).
- **No outbound webhooks** and no generic integrations directory (decision 17).
- **No importers** (Slack, ClickUp) until there is demand.
- **No link or document previews.** Titles only; the server never fetches a
  pasted URL.
- **No enterprise compliance in v1.** No SOC 2, no data residency controls.
- **No native iPhone app.** iPhone gets the installable web app. Android gets an
  Expo app in Phase 7.

---

## 2. Non-negotiables

These do not move without an entry in the decision log.

1. **TypeScript end to end.** One language means one AI can reason over the whole
   codebase.
2. **Four containers to self-host.** Every service added past four is a tax on
   adoption. Today: app, Postgres + pgvector, GoTrue (sign-in) and MinIO, with
   Valkey optional for running more than one app replica (§11).
3. **Clean copyright.** Every line is ours or permissively licensed (§3).
4. **The AI never invents data.** It calls typed procedures or it does nothing (§7).
5. **The agent runs as the user.** It inherits the caller's permissions. Never a
   service account.
6. **One command to install** the self-hosted edition.
7. **One list of plans.** Every plan limit and price lives in
   `packages/shared/src/plans.ts`. Self-host has no limits.

---

## 3. Legal posture

### License

**Apache-2.0.** Permissive, with an explicit patent grant, and not banned by
corporate policy the way AGPL is. Because we own all of the copyright, every
future option stays open.

### Reference repositories

Three repositories are **read-only design reference**. None of their code enters
this codebase. They live outside this working tree (on the owner's Mac, under
`~/Documents/Kan-ban/`), so an editor rooted here cannot reach them by accident.

| repo | license | policy |
|---|---|---|
| `kan` | AGPL-3.0 | Reference only. Copying would make Stoop AGPL. |
| `plane` | AGPL-3.0 | Reference only. Same constraint. |
| `platform` (Huly) | EPL-2.0 | Reference only. |

**What we take:** architecture, domain modelling, lessons. Ideas are not
copyrightable.

**What we never take:** source files, functions, schema DDL, or "rewritten"
derivatives. A rewrite of copyrighted code is still a derivative work.

**Jantahr** (the owner's other product, AGPL-3.0) is where several patterns come
from: billing, analytics, the landing page, the Android app. The owner can
relicense code they wrote. Before porting a Jantahr file, check its git authors;
anything written by someone else is re-implemented from the pattern, not copied.

### Provenance discipline

- `NOTICE` is maintained.
- No file carries a header, comment or identifier traceable to a reference repo.
  CI's **Provenance guard** job greps for them.
- CI's **License policy** job (`pnpm license:check`, `scripts/check-licenses.mjs`)
  fails the build on a copyleft dependency.
- Do not reproduce Slack's logo, wordmark or colours. The Stoop mark is our own
  (`apps/web/components/shell/Mark.tsx`).

### Image optimisation and the LGPL

Image optimisation is on, served by `sharp`, which links libvips under the LGPL.
People upload avatars straight off a phone; without optimisation every viewer
downloads the original to render it at 32 px.

The obligation is met: libvips is unmodified and dynamically linked, its source
is available upstream, and it can be swapped. `NOTICE` says how. It does not
reach Stoop, which stays Apache-2.0. Removing it is one config change
(`images.unoptimized: true` in `apps/web/next.config.ts`, plus ignoring the
optional dependency).

---

## 4. Architecture

### System shape (self-host, and today's development setup)

```
┌──────────────────────────────────────────────────────────────┐
│  CLIENTS   Web (Next.js)   ·   Claude Desktop / Code (MCP)   │
└───────────┬───────────────────────────────┬──────────────────┘
            │ tRPC over HTTP, WebSocket     │ HTTP + API token
┌───────────▼───────────────────────────────▼──────────────────┐
│  APP (one Node process: apps/server, Fastify, mounts Next)   │
│                                                              │
│  tRPC  ·  WS gateway  ·  Hocuspocus  ·  POST /api/ai/turn    │
│  scheduled agents  ·  due jobs (reminders, scheduled msgs)   │
│         │                                                    │
│  ┌──────▼────────────────────────────────────────┐           │
│  │ PROCEDURE LAYER  packages/api                  │ ◄─ the   │
│  │ Zod-validated, permission-checked, RLS-scoped  │   choke  │
│  └──────┬────────────────────────────────────────┘   point   │
└─────────┼────────────────────────────────────────────────────┘
    ┌─────▼──────────────────────────────────────┐
    │ Postgres 17 + pgvector │ Valkey │ MinIO (S3)│
    └────────────────────────────────────────────┘
```

`apps/mcp` is a separate stdio program that runs on the user's machine and calls
the app over HTTP.

### Hosted shape (built in Phase 3; first deploy pending)

- **Vercel** runs the Next.js app and the API as a route handler.
- **Supabase** holds Postgres and Auth (GoTrue). The app still connects as its
  own restricted role; Supabase's Data API stays off
  (`infra/supabase/harden.sql`, run after every migration).
- **Cloudflare Worker** `apps/edge` holds what a serverless function cannot: the
  `WorkspaceHub` Durable Object (realtime fan-out, presence, huddle signalling),
  `DocRoomObject` (Hocuspocus wire protocol, so the editor is unchanged) and
  `Ticker` (an alarm that calls the app's tick endpoint). Files go to R2.
- The edge never touches the database. App and edge talk over HMAC-signed calls
  (`packages/realtime/src/internal-auth.ts`). Browsers authenticate to the edge
  with a short-lived ticket (decision 18).
- The API is one catch-all route in the Next app
  (`apps/web/app/api/[...path]`), off unless `STOOP_HOSTED=true`, over the same
  handlers self-host mounts in Fastify (`packages/server-core`). A ticket is
  issued only to a sign-in that is still live. The edge calls the app back on
  `/api/internal/*`; the app wakes the edge's clock when something is
  scheduled. Postgres is reached through Supabase's transaction pooler.
- Tested together in CI on every pull request ("End to end (hosted)"): the
  whole suite against `next start`, PgBouncer, a Supabase-shaped sign-in
  server and the Worker in `wrangler dev`. Not yet run on a real Supabase
  project, R2 and Vercel; `docs/deploy/hosted.md` is the runbook. The app's
  address is `stoop.devshipit.com`, set up as `jantahr.devshipit.com` is.

### The single choke point

Every read and write, from the web app, the AI agent, Claude over MCP, or a
scheduler, passes through `packages/api`: Zod-validated, permission-checked, one
transaction per request with the workspace scope set for row-level security.
There is nowhere else to reach the database from.

This means:

- The AI cannot reach data the user cannot reach, by structure, not by prompt.
- Every capability the UI has, the AI and Claude get without extra work.
- Permissions are implemented once.

### Key mechanics

- **Row-level security is real.** 23 tenant tables have RLS enabled *and*
  forced, with one workspace-isolation policy each
  (`packages/db/drizzle/0002_row_level_security.sql`). The migration refuses to
  run if a table with `workspace_id` lacks a policy. The app connects as a role
  without superuser or BYPASSRLS, and sets `stoop.workspace_id` and
  `stoop.user_id` per transaction.
- **Every procedure** declares `.meta({ permission })` or
  `unscoped: { reason }`; `authz-matrix.test.ts` sweeps them all.
  Non-members get NOT_FOUND, never FORBIDDEN.
- **Failed procedures roll back.** Errors come from typed `AppError`s; anything
  else is masked.
- **Ordering.** A per-workspace counter row (`workspace_event_seq`) is bumped
  last in each write transaction, and events publish after commit, stamped with
  it. The browser applies every event by re-reading (an echo of its own write
  costs one refetch). It used to drop events at or below the highest number it
  had seen; one write's events share a number, so that lost real updates, and
  it was removed on Dec 2 with the `x-stoop-seq` response header that fed it.
- **The socket is not a data path.** Writes are tRPC over HTTP. The socket
  carries fan-out, presence, typing, cursors and huddle signalling. Self-host
  sockets authenticate with the session cookie and an Origin check. Topics are
  `stp:1:<workspaceId>:<scope>[:<id>]`.
- **Private channels** are a query predicate (public, or a live membership row),
  not RLS. Invisible means NOT_FOUND.
- **Degrade, don't die.** Only the database is a hard dependency (decision 11).
- **No setting unless code reads it.** Env vars must match across
  `packages/server-core/src/env.ts`, `infra/docker-compose.yml`, `infra/.env.example`
  and Helm; `env-contract.test.ts` checks it (decision 13).

---

## 5. Tech stack

All dependencies are permissive, except libvips (LGPL, §3).

| Layer | Choice |
|---|---|
| Language | TypeScript 5.7 |
| Runtime | Node 22 |
| Monorepo | pnpm 10 workspaces + Turborepo 2 |
| Web | Next.js 15 (App Router), React 19, Tailwind v4, Phosphor icons, Geist and Bricolage Grotesque fonts |
| API | tRPC v11 + Zod v4 |
| Server | Fastify 5, `ws` |
| Database | PostgreSQL 17 + pgvector, Drizzle ORM, Postgres full-text search |
| Cache, pub/sub, rate limits | Valkey 8 |
| Collaborative docs | Yjs + Hocuspocus, TipTap 3 editor |
| Auth | Supabase Auth (GoTrue): self-hosted in compose, Supabase's own when hosted. People sign in only through it; programs use `stp_` API tokens |
| Files | S3 API (AWS SDK); MinIO in compose, R2 when hosted |
| AI | Raw `fetch` adapters for Anthropic, Google and OpenAI-compatible APIs. No SDKs |
| MCP | `@modelcontextprotocol/sdk` (stdio) |
| Email | Sign-in mail: GoTrue over SMTP (Resend works). The app's own mail (invitations): `packages/mail`, SMTP |
| Billing | `packages/billing`: Razorpay over `fetch`. Not wired yet |
| Edge | Cloudflare Workers + Durable Objects (`wrangler`) |
| Analytics (cloud public pages only) | Vercel Web Analytics, GA4 after consent |
| Lint and tests | Biome 1.9, Vitest 3, Playwright |
| Deploy | Docker Compose, Helm chart (`infra/helm/stoop`), `infra/install.sh` |

---

## 6. Data model

### Entities

```
Organization
└── Workspace
    ├── Member (user × role: owner, admin, member, guest)
    ├── Team ── TeamMember
    ├── Invitation
    ├── Channel (public, private, dm, group_dm) ── ChannelMember · ChannelBookmark
    │   └── Thread ── Message ── Reaction · Attachment
    ├── Document (Yjs) ── DocumentLink (to documents, messages, channels)
    ├── SavedItem ("Later": a message, a doc or a note; reminder; done)
    ├── ScheduledMessage
    ├── Notification · ActivityLog
    ├── Agent (scheduled AI job) · AiKey · AiApproval · AiAuditLog
    └── ApiToken
```

**One conversation system.** A thread is owned by a channel (its timeline), a
message (a reply thread) or a document (inline discussion). The messages inside
are the same rows in every case. There is no separate comments table, so there is
one search, one inbox and one set of permissions.

### Tables that exist now (29)

From `packages/db/src/schema/*.ts`. Migrations are a fresh baseline:
`0000_extensions`, `0001_initial_schema` (generated), `0002_row_level_security`,
then `0003`–`0006` for the sign-in server (profile triggers, claim batch limits,
profile backfill, and dropping the old sign-in tables).

| file | tables |
|---|---|
| `identity.ts` | `users`, `organizations`, `workspaces`, `members`, `teams`, `team_members`, `invitations` |
| `chat.ts` | `channels`, `channel_members`, `threads`, `messages`, `reactions`, `channel_bookmarks`, `saved_items`, `scheduled_messages` |
| `documents.ts` | `documents`, `document_links` |
| `files.ts` | `attachments` |
| `system.ts` | `notifications`, `activity_log`, `api_tokens`, `workspace_event_seq` |
| `ai.ts` | `agents`, `ai_keys`, `ai_audit_log`, `ai_approvals` |

- **Tenant-scoped (RLS forced):** the 23 tables with a `workspace_id`.
- **Not tenant-scoped:** `users`, `organizations`, `workspaces`. Reads of these
  before a workspace is known go through `SECURITY DEFINER` functions with a
  pinned `search_path`.
- Accounts, passwords and sessions live in the sign-in server's own `auth`
  schema. Triggers on `auth.users` (migration `0003`) keep a `users` profile in
  step under the same id.
- **Planned:** `subscriptions` and `billing_events` (Phase 5), `push_devices`
  (Phase 7).

### Search and AI columns

`messages` and `documents` carry `embedding vector(1536)`, `ai_context jsonb` and
a generated `search_tsv`. A different embedding width is refused loudly, so only
an OpenAI-family model or a 1536-dimension Ollama model can build the semantic
index. Keyword search always works.

---

## 7. AI architecture

"The AI should not hallucinate" is delivered by architecture, not prompts.

### The five-part contract

1. **Tool calls only.** The agent touches the system only by calling a tRPC
   procedure. Zod rejects bad arguments and the agent retries with the error.
2. **Grounded answers with citations.** The links under an answer are the ids the
   tools returned. An answer with nothing to cite should say "I don't have that"
   rather than guess.
3. **Confirm before write.** A write is a database row before it is an action:
   the agent calls `ai.propose`, a human approves with `ai.approve`, and the real
   call carries the approval id. `spendApproval` checks the arguments match and
   consumes the approval in the same transaction. Without one, the call fails
   with `AI_CONFIRMATION_REQUIRED` (HTTP 428).
4. **Permission-scoped.** The agent runs as the caller and inherits their role,
   minus `AGENT_DENIED` (`packages/shared/src/permissions.ts`): anything that
   creates authority outliving the conversation, such as managing members,
   agents, keys or tokens.
5. **Audit trail.** Runs are recorded in `ai_audit_log`.

The agent loop is `POST /api/ai/turn`, deliberately not tRPC: no transaction is
held across model round trips. Each tool call is its own procedure call.

### Tool registry

Tools are generated from the router, never hand-written. A procedure opts in:

```ts
send: workspaceProcedure
  .meta({
    permission: 'channel:post',
    ai: {
      expose: true,
      description: 'Post a message to a channel timeline or to a reply thread. …',
      mutation: true,   // forces confirm-before-write
      risk: 'medium',
    },
  })
  .input(sendSchema)
```

`packages/ai/src/registry.ts` derives the JSON Schema from the Zod input. The
same list is served at `GET /api/ai/tools` for MCP.

### Bring-your-own keys

- Stored per workspace, AES-256-GCM with a per-row key derived by HKDF from
  `ENCRYPTION_MASTER_KEY` (`packages/server-core/src/secrets.ts`). Never returned, never
  logged. No master key means keys cannot be stored.
- Providers: Anthropic, Google, and OpenAI-compatible APIs (OpenAI, OpenRouter,
  Azure OpenAI, Ollama).
- Spend caps are checked before a key is decrypted (`AI_BUDGET_EXHAUSTED`, 402).
- Semantic indexing costs money, so it runs when an admin clicks a button, never
  in the background.

### Scheduled agents

A cron schedule, a fixed prompt, a tool allowlist and a run-as member
(`packages/server-core/src/ai/scheduler.ts`). The summary can be posted to a channel.
Nobody is watching an unattended run, so its writes become proposals that wait
for a person. `agents.auto_approve_tools` is stored but deliberately not honoured.

---

## 8. Claude connector (MCP)

`apps/mcp`, package `@stoop/mcp`.

| transport | for | auth | status |
|---|---|---|---|
| **stdio** | Claude Desktop, Claude Code | workspace API token (`stp_live_…`) | built |
| **streamable HTTP** | claude.ai connectors | OAuth 2.1 | not built |

- **Tools:** the same generated registry as §7. API tokens act as **agents**,
  never as humans, so every write still needs a person's approval.
- **Resources:** this workspace, its channels, its documents.
- **Prompts:** `catch_up`, `channel_digest`, `find_decision`, `draft_reply`.

---

## 9. Editions, plans and billing

### Editions

`apps/web/lib/edition.ts` reads `STOOP_EDITION` at request time, so one image
serves both.

- **Self-host** (the default): `/` points to sign-in; the public pages return not
  found; `robots` asks every crawler to stay away; no analytics.
- **Cloud** (`STOOP_EDITION=cloud`): the public pages exist (decision 21): home,
  `/slack-alternative`, `/pricing`, `/self-host`, `/contact` and
  `/legal/{terms,privacy,refunds,shipping}`, listed once in `PUBLIC_PAGES`
  (`apps/web/lib/site.ts`). The sitemap, `llms.txt`, Markdown versions of pages
  and the analytics allowlist all read that list.

### Plans (`packages/shared/src/plans.ts`)

| | Free | Pro | Business |
|---|---|---|---|
| Price per person per month | — | $4 / ₹349 | $8 / ₹699 |
| Yearly | — | 20% off | 20% off |
| Message history | 90 days (nothing deleted) | unlimited | unlimited |
| Huddle size | 2 | 6 | 6 |
| Storage | 5 GB per workspace | 10 GB per person | 20 GB per person |
| Workflows / docs | 3 / 10 | unlimited | unlimited |
| Guests | no | yes | yes |
| Scheduled agents, audit log, data export, custom roles, priority support | no | no | yes |

Self-host gets every entitlement, unlimited (`entitlementsFor`).

**Status:** the plans drive the pricing page. They are **not enforced** in the
procedure layer yet; that is Phase 5.

### Billing

Razorpay subscriptions with `quantity` = active members. `packages/billing` has
the client, the webhook signature check and the subscription state rules. It is
not wired into the app and the `subscriptions` / `billing_events` tables do not
exist yet (Phase 5). INR first; USD needs Razorpay international payments
approved on the owner's account. Self-host never loads billing.

---

## 10. Features

### Built

- **Chat:** public and private channels, DMs and group DMs, reply threads, a
  Threads page, reactions, pins, channel bookmarks, file attachments, mentions,
  mark unread, per-channel notification levels.
- **Composer:** drafts that survive closing the tab, send later (scheduled
  messages), slash commands `/status /dnd /shrug /topic /mute /unmute /leave`.
- **Search:** keyword search with `from: in: has: before: after:`, plus
  semantic search once an admin builds the index.
- **Inbox and activity:** mentions, DMs, thread replies, reactions, reminders.
- **Saved items:** save a message or doc, remind me, mark done. The base of
  "Later".
- **Huddles:** WebRTC mesh of up to 6 people; media never touches the server.
  Needs https or localhost. `STOOP_ICE_SERVERS` is empty by default; strict
  networks need a TURN server.
- **Docs:** live collaborative editing, links and backlinks. Docs can be opened
  and edited in the UI; creating one in the UI is Phase 4 (decision 16).
- **AI:** the assistant, BYO keys, approvals, scheduled agents, API tokens, MCP.
- **Workspaces:** every new workspace gets **#general**; accepting an invitation
  joins the default channels (`packages/db/src/default-channels.ts`). Teams,
  roles, invitations.
- **Cloud public pages:** landing page, pricing, comparison, self-host, contact,
  legal; JSON-LD, sitemap, `robots`, `llms.txt`, `security.txt`.

### Planned (Phase 4)

- **Later as a to-do list:** message-less notes, In progress / Completed tabs,
  `/todo`.
- **Workflows** rebuilt for chat. Triggers: message posted, reaction added,
  member joined, schedule. Actions: post, DM, add a Later item, run an agent
  prompt under the usual approval rules. No outbound webhooks.
- **Docs created from the sidebar and a channel's Canvas tab.**
- **AI digests** posted by scheduled agents.

The public pages describe Later (saved messages with reminders) but, since
Dec 24, not workflows: add them back to the copy when they exist.

### Known gaps

- Not built: MCP over HTTP with OAuth, a REST/OpenAPI facade.

---

## 11. Phases

### Before the pivot (Aug 31 – Sep 21, 2026)

SprintWire was built in five phases: schema and choke point; realtime, ordering
(a client never sees a stale read after its own write) and collaborative docs;
chat; AI and MCP (semantic search extends keyword search, it does not replace
it); hardening. The chat, docs, AI, realtime and infra parts are what Stoop
stands on. Kickoff notes are in `docs/history/`.

### Stoop (plan approved Oct 26, 2026)

| phase | what | status |
|---|---|---|
| 0 | Merge the Sep 20–21 Mac work (`b82cc4a`) | done |
| 1a | Remove all task and project management | done |
| 1b | Rename SprintWire → Stoop | done |
| 1c | Fresh migration baseline (`0000`–`0002`) | done |
| 1d | Chat seed; #general for every workspace; chat MCP prompts | done |
| — | Design system (`DESIGN.md`), Slack-level polish, landing and legal pages, SEO, analytics; merged to `main` in PR #1 | done (Oct 27) |
| 1e | Rewrite the docs for Stoop | done |
| 2 | Supabase Auth (GoTrue) with email over SMTP/Resend; first-owner setup link; invitations, sign-in links, password reset and address change by email; better-auth removed | done (Oct 30; Helm sign-in waits for Phase 6) |
| 3 | Hosted on Vercel with the edge Worker: `server-core`, pooler-safe DB client, Postgres rate limits, tickets, internal endpoints and job clock, the API inside Next, the browser on the edge, the whole suite in hosted mode in CI | built (Nov 2026); first deploy waits for the Supabase project |
| 4 | Later to-dos, workflows for chat, docs created in the UI, AI digests | planned |
| 5 | Plan limits in the choke point; Razorpay billing | planned |
| 6 | Deploy on `devshipit.com`; self-host edition with GoTrue | planned |
| 7 | Android app (Expo) on the Play Store, with push | planned |

Each phase ends with every gate green, screenshots checked, a commit and a push.

**Exit criteria worth stating:**

- **Phase 2:** sign up, confirm by email, sign in, magic link, reset password and
  invite a new person all work end to end against a real GoTrue; MCP tokens still
  work.
- **Phase 3:** chat, huddle signalling, docs and scheduled messages pass end to
  end in hosted mode.
- **Phase 5:** a Razorpay test payment unlocks Pro; a forged or replayed webhook
  does nothing; a failed payment falls back to Free after grace with nothing
  deleted.
- **Go-live:** only when sign-in and chat work in the cloud.

---

## 12. Repository layout

```
apps/
  web/       Next.js — the app (/w/…) and, in the cloud edition, the public pages
  server/    Fastify — tRPC, WS gateway, Hocuspocus, AI turn, scheduler, jobs; mounts Next
  mcp/       MCP server over stdio (@stoop/mcp)
  edge/      Cloudflare Worker for hosted mode (Durable Objects)
packages/
  db/        Drizzle schema, migrations, seed, migrate runner
  api/       tRPC routers, Zod, permissions — the choke point
  auth/      Supabase sign-in sessions, API tokens, invitations, first-owner setup
  ai/        tool registry and agent runtime
  realtime/  topics, bus, presence, huddles, edge tickets and protocol
  billing/   Razorpay rules and client (unwired)
  mail/      Resend / SMTP / console mailer (unwired)
  shared/    types, permissions, errors, plans
  ui/        design tokens and shared styles
infra/       compose, install.sh, backup/restore, Helm, Supabase hardening
docs/        this file, deploy guides, releasing, history
```

---

## 13. Self-host contract

The promise is one command:

```bash
curl -fsSL https://raw.githubusercontent.com/devag7/stoop/main/infra/install.sh | bash
```

`bash`, not `sh`: on Debian and Ubuntu `/bin/sh` is dash, which has no
`set -o pipefail`. The script is Bash 3.2-safe so macOS works too. The URL
assumes the GitHub repo is renamed to `stoop` before launch.

| requirement | commitment |
|---|---|
| Containers | 4: app, Postgres + pgvector, GoTrue, MinIO (Valkey optional, for several replicas) |
| Host | 2 vCPU, 4 GB RAM minimum per `infra/README.md` |
| Configuration | none required: the installer generates secrets and a self-signed TLS certificate |
| External accounts | none. AI is optional and BYO-key; Ollama works offline |
| Upgrades | pull the new image; migrations run on start |
| Backup | `infra/backup.sh` and `infra/restore.sh` |

**Rule:** a feature that adds a fifth required container is redesigned or made
optional.

### Contracts the app must honour

Four containers push work into the app process. These are binding on
`apps/server`.

| contract | why |
|---|---|
| `GET /api/health` returns 200 when ready, "degraded" if storage or Valkey is down, 503 only without the database | The compose healthcheck and the installer wait on it |
| Terminates its own TLS: `TLS_ENABLED`, `TLS_CERT_FILE`, `TLS_KEY_FILE`; HTTPS on 8443 | There is no reverse-proxy container |
| Creates its S3 bucket on boot if missing | An `mc` sidecar would be a fifth container |
| Runs migrations from `packages/db/dist/migrate.js` in the entrypoint | No separate migration job |
| Runs as uid 10001, non-root | |

### Infrastructure checklist

- [x] MinIO pinned by digest to `cgr.dev/chainguard/minio` (Docker Hub and
  quay.io stopped serving public MinIO images).
- [x] `ghcr.io/devag7/stoop` is built for amd64 and arm64 on pushes to `main`
  and `v*` tags, with build provenance, then smoke-tested against real
  Postgres, Valkey and MinIO (`.github/workflows/release.yml`).
- [ ] Re-test `install.sh` on fresh Ubuntu, Debian and macOS hosts.
- [x] GoTrue joins the stack, Valkey becomes optional (Phase 2, Oct 28–29).

---

## 14. Launch

### Positioning line

> **Stoop is an open-source Slack alternative.**

The one-paragraph answer on the home page (`apps/web/lib/content/home.ts`) is the
reference wording: channels, threads, DMs, huddles, shared docs and an AI
assistant; Pro at $4 a person a month; free when self-hosted.

### Before launch

- Sign-in, chat, huddles and docs working on `stoop.devshipit.com`.
- Workflows and Later built.
- Razorpay live keys (Razorpay checks that the legal pages exist).
- Repo renamed to `stoop` and made public; `install.sh` re-tested.
- Search Console sitemap submitted; IndexNow pinged; analytics checked.
- Demo of Claude working in a workspace over MCP.

### Costs and catches

- Free tiers until launch: Vercel Hobby (non-commercial only), Supabase free
  (pauses after 7 idle days, no backups), Cloudflare free, Resend free.
- The day billing goes live, Vercel Pro is required and Supabase Pro is strongly
  advised.
- Huddles on strict networks need a TURN server, which costs money. Off unless
  enabled.

---

## 15. Risks

| risk | severity | mitigation |
|---|---|---|
| Slack is entrenched; price alone may not move teams | **High** | Self-host and the MCP story are the reasons beyond price. Be honest about where Slack is better (the `/slack-alternative` page says so). |
| Hosted mode is a second runtime (Vercel + edge) beside self-host | **High** | One procedure layer for both; edge tested in real workerd in CI; a hosted end-to-end job in Phase 3. |
| AI quality defines first impressions | **High** | Confirm-before-write and citations make the failure mode "asks again", not "changed your data". |
| Free tiers pause or cap before launch | **Medium** | Nothing goes live on free tiers that take money; upgrade on launch day. |
| Marketing promises features not built yet | **Medium** | The public pages say only what is built (Dec 24); keep them in step with the code. |
| Accidental license contamination | **Medium** | License and provenance jobs in CI; Jantahr ported only from the owner's own files. |
| Self-host footprint creep | **Medium** | The four-container rule. |
| Solo maintainer | **Medium** | Public roadmap and good first issues at launch. |

---

## 16. Decision log

Entries 1–14 were made for SprintWire. They stay as history; where the pivot
changed one, the entry says so.

| # | decision | rationale | date |
|---|---|---|---|
| 1 | Build fresh; all three repos are reference-only | Huly's EPL-2.0 cannot merge with AGPL, and deriving from kan or plane would lock the project to AGPL permanently | locked |
| 2 | Apache-2.0, not AGPL, not an enterprise-edition split | Owning 100% of the copyright keeps every future option open; AGPL is a one-way door that also blocks corporate adoption | locked |
| 3 | TypeScript end to end | One language is what makes the AI layer viable | locked |
| 4 | tRPC + Zod as the single schema source | Makes the AI tool surface generated rather than maintained; eliminates drift structurally | locked |
| 5 | pgvector over a dedicated vector database | Protects the four-container self-host promise | locked |
| 6 | Valkey over Redis | BSD-licensed; avoids the Redis licensing change | locked |
| 7 | Hocuspocus over a custom collaboration service | MIT, proven, and removes the strongest reason anyone would have reached for Huly's code | locked |
| 8 | Embeddings in the schema from Phase 1 | Retrofitting onto a populated database does not happen in practice | locked |
| 9 | Private repository until Phase 4 | A public repo with months of scaffolding commits reads weaker than one that lands finished. *Amended Oct 26, 2026 by entry 15: "Phase 4" was the old plan; the repo now goes public at launch.* | locked |
| 10 | Task ↔ chat unification is the product, not a feature | It is the only claim competitors cannot copy quickly. **Superseded Oct 26, 2026 by entry 15.** | locked |
| 11 | **The database is the only hard dependency** | Storage or cache being unreachable degrades that feature and is reported by `/api/health`; it does not stop the server. Refusing to boot over a missing bucket takes down chat and the API to protect uploads, and deadlocks any compose start where MinIO comes up late. | locked |
| 12 | **`TRUST_PROXY` defaults off** | Auth rate limiting keys on client IP. Trusting `X-Forwarded-For` unconditionally lets a caller choose that IP and spend unlimited password guesses by varying a header. | locked |
| 13 | **No setting exists unless code reads it** | Advertised-but-ignored config is worse than absent config: the operator sets it, believes it took effect, and finds out much later it never did. | locked |
| 14 | **The release pipeline runs the image it publishes** | A green build proves compilation only. Three startup-breaking bugs passed every static check and were caught solely by booting the published image against real services. | locked |
| 15 | **Pivot to Stoop, an open-source Slack alternative** | Decision: remove all task and project management and become a cheaper, open-source Slack, hosted at `stoop.devshipit.com` with a free self-host edition. Kept: chat, huddles, the AI assistant and MCP, collaborative docs, workflows, "Later" to-dos. Auth moves to Supabase Auth with Resend; billing through Razorpay. Why: the owner's call. No data to keep, so the database restarted from a fresh baseline with no upgrade path. Overrides: entry 10, the "self-hosted ClickUp + Slack" thesis, and the old phase plan (entry 9 amended). | Oct 26, 2026 |
| 16 | **Collaborative docs may be created in the UI** | Decision: docs become a Canvas-like part of chat, created from the sidebar and a channel's Canvas tab (built in Phase 4). Why: in a chat product, docs live next to the conversation; with tasks gone there is no other place they come from. Overrides: the owner's earlier rule "no document creation in the web UI". The "no previews of docs or links" rule still stands. | Oct 26, 2026 |
| 17 | **Inbound Razorpay webhooks are allowed; outbound webhooks stay out** | Decision: accept `POST` webhooks from Razorpay, verified by `X-Razorpay-Signature` (HMAC), idempotent by event id. Still no outbound webhooks of any kind, including from workflows and agents. Why: subscriptions cannot be billed without Razorpay telling us about payments; outbound webhooks remain an SSRF and exfiltration path. Overrides: the earlier "webhooks out of scope until launch" rule, for inbound billing events only. | Oct 26, 2026 |
| 18 | **Sockets on the hosted edge authenticate with a first-frame Ed25519 ticket, not the cookie** | Decision: the app checks membership through the choke point and issues a ticket valid for 60 seconds, signed with Ed25519 (`packages/realtime/src/ticket.ts`); the browser sends it as the socket's first frame; the edge verifies it with only the public key. Why: the edge is another host and never sees the app's cookie, and it must not reach the database. Ed25519 means the edge holds nothing that can mint a ticket. The first frame, not the URL, because query strings end up in access logs. Overrides: "sockets authenticate by session cookie on upgrade", for the hosted edge only. Self-host keeps the cookie. | Oct 26, 2026 |
| 19 | **AI crawlers, training bots included, are allowed on the public pages** | Decision: `robots` allows every agent on the public pages of the cloud edition and disallows `/w`, `/api`, `/invite` and `/agent-markdown`. Self-host disallows everything. Why: the owner's choice; being known to AI assistants is worth more than withholding marketing copy. Overrides: nothing earlier; recorded because it is a deliberate, reversible choice. | Oct 27, 2026 |
| 20 | **Analytics: Vercel Web Analytics without cookies, GA4 only after consent, public pages only** | Decision: Vercel Web Analytics counts visits to `PUBLIC_PAGES` without cookies. GA4 loads only after the visitor clicks Allow, with ad signals off and query strings stripped. Neither runs in the app (`/w`), on sign-in or invite pages, or on self-host. Why: the owner wants to measure the public pages, and an app holding private conversations must not carry trackers. Overrides: the earlier "no analytics until the owner chooses one" default. | Oct 27, 2026 |
| 21 | **Public pages exist only when `STOOP_EDITION=cloud`** | Decision: the landing page, pricing, comparison, self-host, contact and legal pages render only in the cloud edition; self-host is the default, its `/` points to sign-in and the rest are not found. Read at request time, so one image serves both. Why: a self-hosted install is somebody's team chat, and nobody arriving there needs to be sold anything. Overrides: nothing; before this there was no landing page. | Oct 27, 2026 |
| 22 | **The first owner of a self-hosted install comes in through a derived setup link** | Decision: `install.sh` prints `APP_URL/setup?token=…`, the token being an HMAC of a fixed label under `AUTH_JWT_SECRET`. The server logs it at boot while nobody has an account, and accepts it only then: the check and the account creation share an advisory lock, so two at once make one owner. Sign-up itself needs SMTP and is off without it. Why: a bare install has no mail server, sign-up without one would create accounts nobody can confirm, and an invitation needs someone already inside. Deriving the token stores nothing new, and anyone holding the secret can already administer accounts. Alternatives rejected: an unauthenticated "first visitor becomes owner" (anyone who reaches the port first wins), a CLI-only command (the owner asked for a link). | Oct 29, 2026 |
| 23 | **One sign-in system: Supabase Auth. better-auth is removed** | Decision: people sign in only through GoTrue (self-hosted) or Supabase Auth (hosted); programs use `stp_` API tokens. better-auth, its `/api/auth` routes, its `BETTER_AUTH_*` settings and its three tables (migration `0006`) are gone. A server started with no sign-in server configured boots, warns that nobody can sign in, and accepts API tokens only. The Helm chart has no sign-in server until Phase 6, and says so. Why: a second, unused way in is attack surface and confusion with no benefit; the web had used GoTrue only since step 4. Overrides: entry 15's "auth moves" is now done. | Oct 30, 2026 |

| 24 | **The hosted API is one Next route over `server-core`; the edge holds every socket** | Decision: on Vercel the API is `app/api/[...path]`, building the same handlers self-host mounts in Fastify (`packages/server-core`) once per instance; it is inert unless `STOOP_HOSTED=true`. Live updates, document rooms and the job clock are the Cloudflare Worker's; the app never holds a socket or a timer. Browsers reach the edge with 60-second tickets, issued only to a sign-in that is still live (a signed-out token still verifies for up to an hour). Inside a procedure only the request's own transaction is used, never the shared pool (three connections per instance; a second connection per request deadlocked it). Why: Vercel functions cannot hold sockets or run timers, and one implementation of every route keeps the two editions from drifting. The domain is `stoop.devshipit.com`, set up as `jantahr.devshipit.com` is (a DNS-only CNAME on Cloudflare to Vercel). | Nov 18, 2026 |

---

*Amend this file in the pull request that changes the behaviour it describes.*
