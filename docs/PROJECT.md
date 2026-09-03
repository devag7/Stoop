# SprintWire — Project Truth File

> **The self-hosted work platform that Claude can actually operate.**
> Tasks, chat, and docs as one object graph, with an AI layer that executes instead of suggesting.

| | |
|---|---|
| **Status** | Pre-development — spec locked, build starting |
| **Repo** | Private until Phase 4, public at launch |
| **License** | Apache-2.0 |
| **Runtime footprint** | 4 containers |
| **Target v1** | ~22 weeks (compressible to ~14) |

This file is the single source of truth. If code and this document disagree, one of them is a bug. Update this file in the same PR that changes the behavior it describes.

---

## 1. Thesis

### What it is

An end-to-end, self-hosted work platform that replaces the ClickUp + Slack + Notion subscription stack for startups and small teams — with an AI assistant that has real execution authority, and a Model Context Protocol server so Claude can drive the entire platform without a browser open.

### Who it is for

Startups and teams of 5–200 currently paying for two or three of ClickUp, Trello, Jira, Linear, Slack, and Notion, who want to consolidate, own their data, and stop paying per-seat.

### The one differentiator

Not "ClickUp and Slack in one app." That is two tabs in one binary and nobody switches for it.

**Tasks and messages are one object graph.**

- Any chat message becomes a task in one click, keeping its thread as context.
- Every task has a native thread; replying in chat replies on the task.
- `@`-mentioning a task in a channel creates a bidirectional link with a live status chip.
- One unified inbox merges chat mentions, task assignments, and review requests.
- The AI reads across both. *"What did we decide about auth in #eng last week, and which tasks came out of it?"* is a question neither ClickUp nor Slack can answer, and SprintWire answers it with citations.

That is the screenshot that travels. Everything else is table stakes.

### What we are explicitly not building

- Not a Slack clone. Chat exists to serve work, not to host watercooler culture at scale.
- Not an enterprise compliance product in v1. No SOC2 posture, no data residency controls.
- Not multi-region. Single-instance self-host is the target.
- Not a mobile-native app in v1. PWA only.

---

## 2. Non-negotiables

These constraints do not move without an explicit entry in the Decision Log.

1. **TypeScript end to end.** One language means one AI can reason over the whole codebase. This is a product requirement, not a preference — the AI assistant's quality is downstream of it.
2. **Four containers to self-host.** app, Postgres, Valkey, MinIO. Every service added past this is a tax on adoption, and adoption is the goal.
3. **Clean copyright.** Every line is ours or permissively licensed. See §3.
4. **The AI never invents data.** It calls typed procedures or it does nothing. See §7.
5. **The agent runs as the user.** It inherits the caller's permissions. Never a service account.
6. **One command to run it.** Every additional install step halves adoption.

---

## 3. Legal posture

### License

**Apache-2.0.** Permissive, includes an explicit patent grant, and is not banned by corporate policy the way AGPL is. Because we own 100% of the copyright, every future option stays open — relicensing, dual-licensing, or adding a commercial tier later. AGPL would have been a permanent one-way door.

### Reference repositories

Three repositories are kept as **read-only design reference**. None of their code enters this
codebase. They deliberately live *outside* this working tree — currently under
`~/Documents/Kan-ban/` — so no reference source is ever a sibling of code being written, and
an editor workspace rooted at `sprintwire/` cannot reach them by accident.

| repo | license | policy |
|---|---|---|
| `kan` | AGPL-3.0 | Reference only. Copying makes SprintWire AGPL permanently. |
| `plane` | AGPL-3.0 | Reference only. Same constraint. |
| `platform` (Huly) | EPL-2.0 | Reference only. Incompatible with AGPL and blocks relicensing. |

**What we take:** architecture, domain modeling, patterns, and the lessons of what they got right and wrong. Ideas and architectures are not copyrightable.

**What we never take:** source files, verbatim functions, schema DDL, or "rewritten" derivatives. A rewrite of copyrighted code is still a derivative work.

**Where Huly's functionality is genuinely wanted**, three legal routes exist and are preferred over reimplementation:
- Depend on published `@hcengineering/*` npm packages as separate works.
- Run Huly services as separate containers behind a network boundary (aggregation, not derivation).
- Use the MIT-licensed alternatives that already exist — Hocuspocus replaces the collaborator service, and is better maintained.

### Provenance discipline

- `NOTICE` file maintained from the first commit.
- No file in this repo may carry a header, comment, or identifier traceable to a reference repo.
- Dependency license scanning runs in CI and fails the build on any copyleft transitive dependency.

---

## 4. Architecture

### System shape

```
┌─────────────────────────────────────────────────────────────┐
│  CLIENTS                                                     │
│  Web (Next.js PWA)   ·   Claude Desktop / Code   ·   REST    │
└───────────┬──────────────────┬───────────────────┬──────────┘
            │ tRPC             │ MCP               │ OpenAPI
            │                  │ stdio + HTTP      │
┌───────────▼──────────────────▼───────────────────▼──────────┐
│  APPLICATION (single Node process, horizontally scalable)    │
│                                                              │
│  ┌────────────┐  ┌────────────┐  ┌────────────┐             │
│  │ tRPC Router│  │ MCP Server │  │ WS Gateway │             │
│  └──────┬─────┘  └──────┬─────┘  └──────┬─────┘             │
│         │               │               │                    │
│  ┌──────▼───────────────▼───────────────▼─────┐             │
│  │  PROCEDURE LAYER  (Zod-validated, RBAC'd)  │  ◄── single │
│  │  the only path to data — no bypass          │      choke  │
│  └──────┬──────────────────────────────────────┘      point  │
│         │                                                    │
│  ┌──────▼─────┐ ┌──────────┐ ┌────────┐ ┌──────────┐        │
│  │ Domain     │ │ AI Agent │ │ Jobs   │ │ Importers│        │
│  │ Services   │ │ Runtime  │ │(BullMQ)│ │          │        │
│  └──────┬─────┘ └────┬─────┘ └───┬────┘ └────┬─────┘        │
└─────────┼────────────┼───────────┼───────────┼──────────────┘
          │            │           │           │
    ┌─────▼────────────▼───────────▼───────────▼─────┐
    │ Postgres 17 + pgvector │ Valkey │ MinIO (S3)   │
    └────────────────────────────────────────────────┘
```

### The single choke point

Every read and write — from the web app, from the AI agent, from Claude over MCP, from the REST API, from an importer — passes through the same Zod-validated, RBAC-checked procedure layer.

This is the most important architectural decision in the project. It means:
- The AI cannot reach data the user cannot reach, structurally rather than by policy.
- Every capability the UI has, the AI and Claude get for free.
- Permissions are implemented once.
- The OpenAPI surface and the MCP tool surface are both generated, never hand-written.

### Patterns borrowed from Huly (concepts, not code)

- **Context propagation seam.** A `withContext` equivalent threading tracing and measurement through every service call. Huly's graph showed this as the single highest-betweenness node in their backend — it is the pattern that made their system observable.
- **Transaction ordering.** Ordering guarantees on writes before they reach live queries, preventing the classic race where a subscriber sees a stale read after its own mutation.
- **Reference-counted resources.** Sessions and subscriptions release deterministically rather than relying on GC timing.

---

## 5. Tech stack

All dependencies permissive (MIT / Apache-2.0 / BSD / PostgreSQL license). No copyleft in the dependency tree.

| Layer | Choice | License | Rationale |
|---|---|---|---|
| Language | TypeScript 5.7 | Apache-2.0 | Non-negotiable — see §2 |
| Runtime | Node 22 LTS | MIT | Bun for scripts only; don't bet self-host reliability on it |
| Monorepo | Turborepo + pnpm | MPL-2.0 / MIT | Rush is overkill at this scale |
| Frontend | Next.js 15 App Router, React 19 | MIT | |
| UI | Tailwind v4 + shadcn/ui (Radix) | MIT | Largest contributor pool, most forkable |
| API | tRPC v11 | MIT | **Every procedure is a free, typed AI tool** |
| Schema | Zod v4 | MIT | **One source of truth: DB ↔ API ↔ AI tools ↔ OpenAPI ↔ forms** |
| Database | PostgreSQL 17 | PostgreSQL | |
| ORM | Drizzle | Apache-2.0 | SQL-transparent, good migrations, no ORM lock-in |
| Vector | pgvector | PostgreSQL | Same database — no extra container |
| Search | Postgres FTS → opt-in Typesense | PostgreSQL / GPL-3 (separate process) | Never Elasticsearch; too heavy for self-host |
| Cache / queue | Valkey + BullMQ | BSD-3 / MIT | Valkey over Redis — avoids the license change |
| Realtime | `ws` + Valkey pub/sub; opt-in Centrifugo at scale | MIT | |
| Collaborative docs | Yjs + Hocuspocus | MIT | Legal, better-maintained equivalent of Huly's collaborator |
| Editor | TipTap v2 core | MIT | |
| Whiteboard | tldraw | Apache-2.0 (verify tier at integration) | High screenshot value, low build cost |
| Auth | better-auth | MIT | Org/team plugins, OIDC/SAML, self-host friendly |
| Files | S3 API; MinIO in compose | Container boundary — no license transfer | |
| AI | Vercel AI SDK v5 | Apache-2.0 | Provider-agnostic: Anthropic, OpenAI, Gemini, Ollama, OpenRouter |
| MCP | `@modelcontextprotocol/sdk` | MIT | |
| Email | Nodemailer + React Email | MIT | |
| Telemetry | OpenTelemetry + Pino | Apache-2.0 / MIT | |
| Testing | Vitest + Playwright | MIT / Apache-2.0 | |
| Deploy | Docker Compose, Helm chart, `install.sh` | | |

---

## 6. Data model

### Core entities

```
Organization
└── Workspace
    ├── Member (User × Role × capacity)
    ├── Team
    ├── Project
    │   ├── WorkItem ──┬── SubItem
    │   │              ├── Relation (blocks, relates, duplicates)
    │   │              ├── Comment / Thread     ◄─┐
    │   │              ├── Attachment            │  the unification
    │   │              ├── TimeEntry             │  edge — one graph,
    │   │              └── CustomFieldValue      │  not two systems
    │   ├── Cycle (sprint)                       │
    │   ├── Module (epic)                        │
    │   ├── State (workflow column)              │
    │   ├── Label · Estimate · View              │
    │   └── Automation (rule)                    │
    ├── Channel ────────── Message ──────────────┘
    │                      └── Thread · Reaction · Attachment
    ├── Document (Yjs) ─── bidirectional links to WorkItem, Message
    ├── Goal (OKR)
    ├── Form (public intake)
    └── Agent (scheduled AI job)
```

### Cross-cutting columns

Every content-bearing entity carries:

| column | purpose |
|---|---|
| `embedding vector(1536)` | semantic search and RAG, populated async |
| `ai_context jsonb` | agent-visible summary and metadata |
| `search_tsv tsvector` | keyword search, generated column |
| `workspace_id` | tenant scope — enforced by row-level policy, never by application code alone |

**This is a Phase 1 decision, not a Phase 4 one.** Retrofitting embeddings onto a populated schema is expensive and will not happen if deferred.

### Domain model provenance

The work-management domain — cycles, modules, states, estimates, intake, custom properties, views — is modeled after the shape Plane arrived at, which is the most complete open-source expression of it. Modeled after, not copied from: the entities are rewritten in Drizzle with our own naming, keys, and constraints.

---

## 7. AI architecture

The requirement is "the AI should not hallucinate." Prompt engineering does not deliver that. Architecture does.

### The five-part contract

**1. Tool-calling only, never free generation of data.**
The agent's only means of touching the system is calling a tRPC procedure. Zod rejects malformed arguments and the agent retries with the validation error as feedback. The model is never asked to produce a record; it is asked to choose and parameterize a call.

**2. Grounded retrieval with mandatory citations.**
Every factual claim resolves to a `work_item_id`, `message_id`, or `document_id`, rendered as a clickable chip. An answer that cannot cite is returned as "I don't have that in this workspace" rather than a guess.

**3. Confirm before write.**
Mutations render a diff preview. The user approves. Bulk operations always preview, with no exception and no "don't ask again" for destructive scopes.

**4. Permission-scoped execution.**
The agent runs inside the caller's session and inherits their RBAC. It cannot read a private channel the user cannot read. This is enforced by the choke point in §4, not by prompt instruction — prompt instructions are not a security boundary.

**5. Full audit trail.**
Every AI action is recorded with the prompt that caused it, the tools called, arguments, results, and approval state.

### Tool registry

Tools are **generated from the tRPC router**, never hand-written. A procedure opts in with metadata:

```ts
export const updateWorkItem = protectedProcedure
  .meta({
    ai: {
      expose: true,
      description: "Update fields on a work item. Prefer over delete+create.",
      mutation: true,          // forces confirm-before-write
      risk: "low",
    },
  })
  .input(updateWorkItemSchema)
  .mutation(...)
```

The registry derives the JSON Schema from the Zod input. Adding a feature adds an AI capability with zero extra work — and the AI can never drift out of sync with the API, because there is only one definition.

### Bring-your-own keys

- Per-workspace, envelope-encrypted at rest with a server master key. Never logged, never returned by any read endpoint, redacted in all telemetry.
- Provider adapters: Anthropic, OpenAI, Google, OpenRouter, Ollama (fully local option matters to the self-host audience).
- Per-workspace spend caps and rate limits, with usage visible to workspace admins.

### Scheduled agents

Cron-triggered agents with a fixed prompt, a tool allowlist, and a delivery target — *"every Monday 9am, review the active cycle, flag at-risk items, post a summary to #standup."* Nothing self-hosted does this today. It is a strong Phase 4 demo.

---

## 8. Claude connector (MCP)

Two transports from one implementation:

| transport | target | auth |
|---|---|---|
| **stdio** | Claude Desktop, Claude Code, local agents | API token from workspace settings |
| **streamable HTTP** | claude.ai remote connectors | OAuth 2.1 with PKCE |

**Tool surface:** the same generated registry as §7. Claude gets exactly the capabilities the in-app assistant has, scoped to the connecting user's permissions.

**Resources:** workspaces, projects, cycles, and documents exposed as MCP resources so Claude can browse context without burning tool calls.

**Prompts:** shipped templates — sprint planning, standup summary, backlog triage, retro synthesis.

This is the launch headline. The demo is 90 seconds of Claude planning a sprint in SprintWire with no browser open.

---

## 9. Migration

Switching cost is the only reason teams stay on ClickUp. This is a first-class feature, not an afterthought.

### One pipeline, many sources

```
Source Adapter → Canonical IR → Validator → Writer → Reconciliation Report
```

Adapters are thin; the IR and writer are shared. Adding Asana after ClickUp is days, not weeks.

| source | priority | scope |
|---|---|---|
| **ClickUp** | P0 | spaces, folders, lists, tasks, subtasks, custom fields, comments, attachments, assignees, time tracking, statuses |
| Trello | P1 | boards, lists, cards, checklists, labels, attachments |
| Jira | P1 | projects, issues, sprints, epics, custom fields |
| Linear | P2 | teams, issues, cycles, projects |
| Asana | P2 | portfolios, projects, tasks, sections |
| Slack | P2 | export ZIP → channels, messages, threads, files |

### Requirements

- **Dry run first.** Every import previews counts, detected conflicts, and unmappable fields before writing.
- **Resumable.** Job-based, chunked, survives restart.
- **Idempotent.** External IDs are retained so re-running reconciles rather than duplicating.
- **Honest reporting.** Anything that could not be mapped is listed explicitly. Silent data loss during a migration is how you lose a team permanently.

---

## 10. Feature specification

### Tier A — parity (a team cannot switch without these)

Work items with sub-items and relations · cycles/sprints · modules/epics · custom workflow states · estimates and story points · custom properties · labels · saved views with filters · board, list, table, calendar, and timeline layouts · intake and triage · file attachments · comments and threads · notifications · search · roles and permissions · teams and capacity · time tracking and timesheets · burndown and velocity analytics

### Tier B — differentiators (why they switch)

| # | feature | why |
|---|---|---|
| 1 | **Task ↔ chat as one graph** | The thesis. Nothing else does this. |
| 2 | **AI with execution authority** | Not a summarizer. It does the work. |
| 3 | **MCP / Claude connector** | The 2026 star magnet. Nobody at scale owns it yet. |
| 4 | **Automation rules engine** | What ClickUp charges the most for |
| 5 | **Command palette, keyboard-first** | Linear's actual moat is speed |
| 6 | **Local-first optimistic UI** | ClickUp's top complaint is that it is slow. Beat them and say so on the landing page. |
| 7 | **Semantic search across tasks, chat, and docs** | One box, everything, self-hosted |
| 8 | **Scheduled AI agents** | Genuinely novel in this category |
| 9 | **Docs and wiki with bidirectional links** | The Notion third of the stack |
| 10 | **Guest / client portal** | Agencies switch for this alone |
| 11 | **Public forms → intake** | |
| 12 | **Git integration** (GitHub / GitLab PR ↔ item) | Dev-team adoption path |
| 13 | **Email → task** | |
| 14 | **Calendar sync** (CalDAV / Google / Outlook) | |
| 15 | **Goals / OKRs** | |
| 16 | **Whiteboard** (tldraw) | Cheap to add, high screenshot value |
| 17 | **PWA mobile** | Native deferred past v1 |

---

## 11. Phases

Phases overlap deliberately. Dates are relative to project start.

### Phase 1 — Core Spine · weeks 1–6

Scaffold the monorepo. Build the domain model, the procedure layer, and the choke point everything else depends on.

**Deliverables**
- Turborepo + pnpm workspace, CI, license scanning
- Full Drizzle schema including `embedding`, `ai_context`, `search_tsv` columns
- tRPC procedure layer with Zod validation and RBAC middleware
- better-auth: email, OAuth, organizations, teams, invitations
- Work items, projects, cycles, modules, states, labels, estimates, custom properties
- Board, list, and table layouts
- Docker Compose with all four containers and a working `install.sh`

**Exit criteria** — A team can install SprintWire with one command, create a workspace, run a sprint, and never touch a config file.

---

### Phase 2 — Realtime & Documents · weeks 5–10

Make it feel alive. This is where the "not slow like ClickUp" claim is earned.

**Deliverables**
- WebSocket gateway with Valkey pub/sub fan-out
- Presence, live cursors, typing indicators
- Optimistic mutations with rollback; transaction ordering so a client never sees a stale read after its own write
- Yjs + Hocuspocus collaborative documents; TipTap editor
- Bidirectional links between documents and work items
- Activity feed, notification system, unified inbox shell
- Calendar and timeline layouts

**Exit criteria** — Two browsers, same board, sub-100ms propagation. Documents survive concurrent editing without conflict.

---

### Phase 3 — Chat & Unification · weeks 9–14

Build the differentiator. Everything before this was table stakes; this is the reason the product exists.

**Deliverables**
- Channels, DMs, group DMs, threads, reactions, file sharing, mentions
- **Message → work item in one click, thread preserved as context**
- **Work item threads that are the same objects as channel threads**
- **`@`-mention a work item in chat → bidirectional link with live status chip**
- Unified inbox merging chat mentions, assignments, and review requests
- Cross-surface search
- Command palette across every entity type

**Exit criteria** — A conversation in `#eng` produces three tasks without leaving the channel, and each task carries its originating discussion.

---

### Phase 4 — AI & MCP · weeks 13–18

The headline.

**Deliverables**
- BYO key management with envelope encryption; provider adapters for Anthropic, OpenAI, Google, OpenRouter, Ollama
- Tool registry auto-derived from tRPC `.meta({ ai })`
- Embedding pipeline; pgvector semantic search with citations
- Agent runtime: tool loop, confirm-before-write diffs, permission inheritance, full audit log
- In-app assistant UI
- **MCP server — stdio and streamable HTTP with OAuth 2.1**
- Scheduled agents with cron triggers and tool allowlists
- Automation rules engine

**Exit criteria** — Claude Desktop connects, plans a sprint, and creates the work items — with every action logged, permission-checked, and confirmed. Recorded as the launch video.

---

### Phase 5 — Migration, Hardening & Launch · weeks 17–22

**Deliverables**
- Importer pipeline plus the ClickUp adapter (P0), then Trello and Jira
- Slack export importer
- Performance pass: query budgets, N+1 elimination, index audit, 10k-item board benchmark
- Security pass: authz test matrix, rate limits, secret handling review, dependency audit, third-party penetration test
- Helm chart, backup/restore runbook, upgrade path
- Documentation site, API reference, self-host guide
- Landing page, demo video, comparison table
- Seeded roadmap and good-first-issues before the repo goes public

**Exit criteria** — A ClickUp workspace imports cleanly and the team never opens ClickUp again.

---

## 12. Repository layout

The reference repositories are **not** siblings of this one — see §3. They sit in a separate
folder (`~/Documents/Kan-ban/`) so they cannot be opened in the same editor workspace.

```
Kan-ban/
└── sprintwire/
    ├── apps/
    │   ├── web/            # Next.js 15 — app, marketing, docs
    │   ├── server/         # Node — tRPC, WS gateway, jobs, Hocuspocus
    │   └── mcp/            # MCP server — stdio + HTTP transports
    ├── packages/
    │   ├── db/             # Drizzle schema, migrations, seed
    │   ├── api/            # tRPC routers, Zod schemas, RBAC — the choke point
    │   ├── ai/             # providers, tool registry, agent runtime, RAG
    │   ├── realtime/       # WS protocol, presence, pub/sub
    │   ├── importers/      # adapters, canonical IR, writer
    │   ├── ui/             # shadcn-based design system
    │   └── shared/         # types, constants, utilities
    ├── infra/              # compose, Helm, install.sh, backup scripts
    ├── docs/
    │   └── PROJECT.md      # this file
    └── graphify-out/       # knowledge graph, rebuilt each phase
```

---

## 13. Self-host contract

The promise is one command. Everything below serves it.

```bash
curl -fsSL https://raw.githubusercontent.com/devag7/sprintwire/main/infra/install.sh | bash
```

`bash`, not `sh`: on Debian and Ubuntu `/bin/sh` is dash, which has no `set -o pipefail`. The script is Bash 3.2-safe so macOS works too.

No domain is owned. The project runs at zero infrastructure cost: the installer is served from GitHub raw, the app binds to `localhost` by default, and pointing a real domain at it is documented as an optional step in `infra/README.md`. Revisit before launch — a short domain is worth buying for the install command alone.

| requirement | commitment |
|---|---|
| Containers | 4 — app, Postgres+pgvector, Valkey, MinIO |
| Minimum host | 2 vCPU, 4 GB RAM |
| Required configuration | none — sane defaults, generated secrets, self-signed TLS out of the box |
| External accounts required | none. AI is optional and BYO-key. Ollama supported for fully offline operation. |
| Upgrades | `docker compose pull && up -d`; migrations run automatically and are reversible |
| Backup | single documented command, restore tested in CI |

**Rule:** any feature that adds a fifth required container gets redesigned or made optional. No exceptions.

### Contracts the app must honor

Holding to four containers pushes work into the app process that a fifth container would otherwise do. These are binding on `apps/server` — the stack does not start without them.

| contract | why it exists |
|---|---|
| `GET /api/health` returns 200 when ready | Compose healthcheck and the installer's readiness wait both depend on it |
| Terminates its own TLS — `TLS_ENABLED`, `TLS_CERT_FILE`, `TLS_KEY_FILE`; HTTP on 3000, HTTPS on 8443 | No reverse-proxy container exists, so the app is the TLS endpoint |
| Creates its own S3 bucket on boot if absent | An `mc` sidecar would be a fifth container |
| Runs migrations from a built bundle at `packages/db/dist/migrate.js` | The entrypoint migrates before serving; no separate migration job |
| Runs as uid 10001, non-root | Certs are mode 644 inside a 700 install dir so the container can read them |

### Pre-launch checklist for infrastructure

- [x] **Pin the MinIO image** — `RELEASE.2025-09-07T16-13-09Z`. A floating `latest` would let an upstream release break the one-command promise for every new installer.
- [x] **Publish `ghcr.io/devag7/sprintwire`** — `.github/workflows/release.yml` builds multi-arch (amd64 + arm64), publishes on every push to `main` and on version tags, attaches build provenance, then smoke-tests the published image against real Postgres, Valkey, and MinIO before it is considered good.
- [ ] Re-test `install.sh` on fresh Ubuntu, Debian, and macOS hosts.

### Image optimization and the LGPL

Image optimization is on, served by `sharp`, which links libvips under LGPL-3.0-or-later.

This is a deliberate trade. People upload avatars straight off a phone and drop screenshots into work items; without optimization every viewer downloads a 5 MB original to render it at 32 px. That cost lands hardest on exactly the small self-hosted deployments this product targets.

The LGPL obligation is real and met: libvips is unmodified, dynamically linked, its source is available upstream, and recipients can substitute their own build. `NOTICE` documents all four along with how to swap or remove it. The obligation attaches to libvips alone and does not reach SprintWire, which stays Apache-2.0.

Removing it is one config change if that trade ever stops being worth it — `images.unoptimized: true` plus adding sharp to `pnpm.ignoredOptionalDependencies`. Nothing else depends on it.

---

## 14. Launch

Feature parity earns zero stars. Nobody stars "another Trello." The product is 60% of the outcome; the launch is 40%, and it gets planned with the same rigor.

### Positioning line

> **The self-hosted ClickUp + Slack that Claude can actually operate.**

### Pre-launch checklist

- 90-second demo video: Claude plans a sprint in SprintWire, no browser open
- Landing page with a live demo instance, reset hourly
- README with a comparison table against ClickUp, Linear, Plane, and Huly
- 30–40 seeded issues and a public roadmap — an empty repo reads abandoned
- `install.sh` tested on fresh Ubuntu, Debian, and macOS hosts
- Import-from-ClickUp working and prominent on the landing page

### Sequence

Tuesday 8am ET — Hacker News (Show HN) → Product Hunt same morning → r/selfhosted and r/opensource → relevant Discord and Slack communities → follow-up technical writeup on the MCP architecture on day 3.

### Honest expectation

20k stars in a week is top-0.1% territory — Dify and Supabase launch scale. It is achievable, and it will not come from the feature list. It comes from a sharp one-liner, a single install command, a demo that makes people say "wait, it *does* that?", and launch timing executed carefully. Plan for 3–5k as the realistic strong outcome and treat 20k as the stretch.

---

## 15. Risks

| risk | severity | mitigation |
|---|---|---|
| Scope — three products in one is genuinely large | **High** | Phase gates are hard. Nothing from Phase N+1 starts until Phase N exits. Cut Tier B features before extending timelines. |
| AI quality disappoints and defines first impressions | **High** | Confirm-before-write and mandatory citations mean the failure mode is "asks again," not "corrupted your board." Ship narrow and reliable over broad and impressive. |
| Realtime + chat + collaborative docs are each hard | **High** | Hocuspocus and Centrifugo are proven; do not build what is already MIT-licensed and battle-tested. |
| Accidental license contamination | **High** | CI license scanning; no reference repo open in the same editor workspace while writing corresponding code; NOTICE maintained from commit one. |
| ClickUp import fidelity — a bad import loses the team forever | **Medium** | Dry-run preview, reconciliation report, explicit unmapped-field listing. Never fail silently. |
| Self-host footprint creep | **Medium** | The four-container rule is enforced in review. |
| Launch lands flat | **Medium** | Demo video and landing page are Phase 5 blockers, not afterthoughts. |
| Solo-maintainer burnout | **Medium** | Public roadmap and good-first-issues from day one to build contributor flow early. |

---

## 16. Decision log

| # | decision | rationale | date |
|---|---|---|---|
| 1 | Build fresh; all three repos are reference-only | Huly's EPL-2.0 cannot merge with AGPL, and deriving from kan or plane would lock the project to AGPL permanently | locked |
| 2 | Apache-2.0, not AGPL, not an enterprise-edition split | Owning 100% of the copyright keeps every future option open; AGPL is a one-way door that also blocks corporate adoption | locked |
| 3 | TypeScript end to end | One language is what makes the AI layer viable — it is a product requirement, not a stack preference | locked |
| 4 | tRPC + Zod as the single schema source | Makes the AI tool surface and OpenAPI generated rather than maintained; eliminates drift structurally | locked |
| 5 | pgvector over a dedicated vector database | Protects the four-container self-host promise | locked |
| 6 | Valkey over Redis | BSD-licensed; avoids the Redis licensing change | locked |
| 7 | Hocuspocus over a custom collaboration service | MIT, proven, and removes the strongest reason anyone would have reached for Huly's code | locked |
| 8 | Embeddings in the schema from Phase 1 | Retrofitting onto a populated database does not happen in practice | locked |
| 9 | Private repository until Phase 4 | A public repo with months of scaffolding commits reads weaker than one that lands finished | locked |
| 10 | Task ↔ chat unification is the product, not a feature | It is the only claim competitors cannot copy quickly | locked |
| 11 | **The database is the only hard dependency** | Storage or cache being unreachable degrades that feature and is reported by `/api/health`; it does not stop the server. Refusing to boot over a missing bucket takes down boards, chat and the API to protect uploads, and deadlocks any compose start where MinIO comes up late. | locked |
| 12 | **`TRUST_PROXY` defaults off** | Auth rate limiting keys on client IP. Trusting `X-Forwarded-For` unconditionally lets a caller choose that IP and spend unlimited password guesses by varying a header. | locked |
| 13 | **No setting exists unless code reads it** | Advertised-but-ignored config is worse than absent config: the operator sets it, believes it took effect, and finds out much later it never did. Variables are deleted until the code that honours them lands. | locked |
| 14 | **The release pipeline runs the image it publishes** | A green build proves compilation only. Three separate startup-breaking bugs — a variable-name mismatch, an unstartable dependency, and a hard dependency that should not have been one — passed every static check and were caught solely by booting the published artifact against real services. | locked |

---

*Amend this file in the pull request that changes the behavior it describes.*
