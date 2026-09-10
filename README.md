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
| Chat | Channels, DMs, threads, reactions, mentions, private channels |
| Docs | Collaborative editing over Yjs, with live carets |
| Realtime | Every mutation announces itself; two browsers converge in ~150ms end to end |
| AI | Anthropic, Google, and any OpenAI-compatible endpoint including Ollama · scheduled agents · automations · confirm-before-write · per-workspace spend caps |
| Security | Row-level security forced on 45 tables · envelope-encrypted provider keys · Valkey-backed rate limits · an audit row per agent turn |

Roughly: 51 tables, 128 procedures, 680 unit tests, 48 end-to-end tests against a real stack.

**Not built:** importers from ClickUp or Slack (parked on the `importers` branch until somebody asks), MCP over HTTP, and a Helm chart. See §7 of [`docs/PROJECT.md`](docs/PROJECT.md).

## Stack

TypeScript end to end · Next.js 15 · tRPC v11 · Drizzle · PostgreSQL 17 + pgvector · Valkey · Yjs/Hocuspocus · `@modelcontextprotocol/sdk`

Provider adapters are written here rather than taken from an SDK — three files, one interface, no framework between us and an HTTP request we need to reason about.

Every dependency is permissively licensed. CI fails on copyleft.

## Development

```bash
pnpm install
pnpm db:migrate
pnpm dev
```

Node 22+, pnpm 10+, Docker. `pnpm test` for unit tests, `pnpm test:e2e` for the end-to-end suite, which brings up its own stack.

## Contributing

Issues and discussion are welcome. Pull requests are not being merged yet — the
foundation still moves week to week and a PR would rot before it landed.

One rule that will not change: **no code from copyleft-licensed projects enters this repository.** See [`NOTICE`](NOTICE).

## License

Apache-2.0. Yours to run, modify, and deploy — commercially or otherwise.
