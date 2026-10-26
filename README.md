<div align="center">

# SprintWire

**The self-hosted work platform that Claude can actually operate.**

Tasks, chat, and docs as one object graph — with an AI layer that executes instead of suggesting.

[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![Status](https://img.shields.io/badge/status-beta-yellow)](docs/PROJECT.md)

</div>

---

> **Beta.** It installs, it runs, and every feature described below is built and
> tested. It has not yet been run by a team other than its author, so treat the
> first week as a trial and keep the backups the installer sets up for you.
> The full specification lives in [`docs/PROJECT.md`](docs/PROJECT.md).

## What this is

Most teams pay for ClickUp *and* Slack *and* Notion. SprintWire replaces all three, runs on your own server, and adds something none of them have: an AI assistant with real execution authority, reachable from Claude over the Model Context Protocol.

**The thing that makes it different:** tasks and messages are not two systems with an integration between them. They are one object graph.

- A chat message becomes a work item in one click, keeping its thread as context
- Every work item's thread *is* a chat thread — the same objects, not a parallel comment system
- `@`-mention a work item in a channel and it links both ways, with a live status chip
- One inbox for chat mentions, assignments, and review requests

Which means you can ask: *"What did we decide about auth in #eng last week, and which tasks came out of it?"* — and get an answer with citations. Neither ClickUp nor Slack can answer that question.

## Install

```bash
curl -fsSL https://raw.githubusercontent.com/devag7/sprintwire/main/infra/install.sh | bash
```

Four containers. No configuration. No external accounts. AI is optional and uses your own API key — or a fully local model through Ollama.

Requires Docker and 2 vCPU / 4 GB RAM. See [`infra/README.md`](infra/README.md) for upgrades, backups, and adding a domain.

**Hosting it:** [free, on Oracle's always-free ARM machine](docs/deploy/free.md) (with the catches spelled out), or [on AWS](docs/deploy/aws.md) for roughly $15–30 a month. Both keep every feature, including huddles.

## Connect Claude

SprintWire ships an MCP server over **stdio**, so Claude Desktop and Claude Code can plan sprints, triage backlogs and create work items without a browser open. Authenticate with a workspace API token from Settings → AI, which is also where the screen hands you this exact block with the values filled in.

```json
{
  "mcpServers": {
    "sprintwire": {
      "command": "npx",
      "args": ["-y", "@sprintwire/mcp"],
      "env": {
        "SPRINTWIRE_URL": "https://your-instance.example.com",
        "SPRINTWIRE_TOKEN": "swk_live_…",
        "SPRINTWIRE_WORKSPACE_ID": "…"
      }
    }
  }
}
```

To run a local build instead of the published package, point `command` at `node` and `args` at your checkout's `apps/mcp/dist/index.js`.

Streamable HTTP with OAuth 2.1, which is what claude.ai connectors need, is **not built yet** — stdio is the only transport today.

Three properties hold for everything Claude does, and they are enforced structurally rather than by prompt instruction:

- **It calls the same procedures you do.** One tRPC choke point is the only path to the database, for the web app, the agent runtime, MCP and the schedulers alike. The assistant cannot reach data you cannot reach because there is nowhere else to reach it from.
- **An API token acts as an agent, not as you.** Narrower than your own role: a token can never invite a member, manage another agent, or write an automation, however senior the person who minted it. Authority that outlives the conversation is not something a conversation may create.
- **Writes wait for you.** A mutation proposes a diff and stops. Approving it is an act of a human actor, bound to that exact tool and those exact arguments, single-use, and recorded — so approving "archive project A" cannot execute "delete project B".

## What is in it

| | |
| --- | --- |
| Work | Board, list, table, timeline and calendar views · cycles · modules · custom fields · estimates · labels · sub-items |
| Chat | Channels, DMs, threads, reactions, mentions (people, `@team`, `@channel`), private channels, per-channel notification level, channel bookmarks, drafts that survive closing the tab |
| Huddles | Live audio in any channel, with screen sharing. Peer to peer in a mesh — the media never touches the server, so there is nothing here to record and nothing to leak from a compromised backend |
| You | Per-workspace status with an expiry · do not disturb that defers rather than drops · saved items with reminders |
| Docs | Collaborative editing over Yjs, with live carets |
| Realtime | Every mutation announces itself; two browsers converge in ~150ms end to end |
| AI | Anthropic, Google, and any OpenAI-compatible endpoint including Ollama · scheduled agents · automations · confirm-before-write · per-workspace spend caps |
| Security | Row-level security forced on every one of the 45 tenant-scoped tables — a migration refuses to run if a new one is missing a policy · envelope-encrypted provider keys · Valkey-backed rate limits · an audit row per agent turn |

Roughly: 53 tables, 194 procedures, 1,054 unit and integration tests (88 of them need a real Postgres), and Playwright end-to-end tests against a real stack.

**Not built:** importers from ClickUp or Slack (parked on the `importers` branch until somebody asks), MCP over HTTP, webhooks and public intake forms (both are a request made from inside your network on somebody else's say-so — see §7 of [`docs/PROJECT.md`](docs/PROJECT.md) for the reasoning, which is the same reason the automation engine refuses `call_webhook`).

### Huddles and your network

A huddle's audio goes browser to browser. On one office network, or between two
machines behind ordinary NAT, the two browsers find each other with no help and
you need to configure nothing.

Behind symmetric NAT or a restrictive firewall they cannot, and a relay is the
only path. Set `SPRINTWIRE_ICE_SERVERS` to your own STUN and TURN servers — the
UI says so plainly when a connection fails rather than leaving a silent tile.
It is empty by default on purpose: pointing it at a public STUN service would
send every self-hosted install's addresses to a third party out of the box, to
fix a case many installs do not have.

## Stack

TypeScript end to end · Next.js 15 · tRPC v11 · Drizzle · PostgreSQL 17 + pgvector · Valkey · Yjs/Hocuspocus · `@modelcontextprotocol/sdk`

Provider adapters are written here rather than taken from an SDK — three files, one interface, no framework between us and an HTTP request we need to reason about.

Every dependency is permissively licensed. CI fails on copyleft.

## Development

```bash
pnpm install
pnpm db:migrate
pnpm --filter @sprintwire/db seed
pnpm dev
```

Node 22+, pnpm 10+, Docker. `pnpm test` for unit tests, `pnpm test:e2e` for the end-to-end suite, which brings up its own stack.

The seed gives a working board and two people to try it with: `dev@sprintwire.local` (the workspace owner) and `ada@sprintwire.local` (a member), both with the password `sprintwire-dev`. Sign in as each in two browsers to try direct messages, calls and invitations between them. These are development accounts only — the seed refuses to run in production.

## Contributing

Issues and discussion are welcome. Pull requests are not being merged yet — the
foundation still moves week to week and a PR would rot before it landed.

One rule that will not change: **no code from copyleft-licensed projects enters this repository.** See [`NOTICE`](NOTICE).

## License

Apache-2.0. Yours to run, modify, and deploy — commercially or otherwise.
