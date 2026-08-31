<div align="center">

# SprintWire

**The self-hosted work platform that Claude can actually operate.**

Tasks, chat, and docs as one object graph — with an AI layer that executes instead of suggesting.

[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![Status](https://img.shields.io/badge/status-pre--release-orange)](docs/PROJECT.md)

</div>

---

> **Pre-release.** Phase 1 of 5 is in progress. Not yet usable.
> The full specification lives in [`docs/PROJECT.md`](docs/PROJECT.md) — it is the single source of truth for this project.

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

SprintWire ships an MCP server, so Claude can plan sprints, triage backlogs, and create work items without a browser open.

| Transport | For | Auth |
| --- | --- | --- |
| stdio | Claude Desktop, Claude Code | Workspace API token |
| Streamable HTTP | claude.ai connectors | OAuth 2.1 + PKCE |

Every action Claude takes is permission-checked against *your* account, previewed before it writes, and written to an audit log. The assistant cannot reach data you cannot reach — enforced structurally, not by prompt instruction.

## Stack

TypeScript end to end · Next.js 15 · tRPC · Drizzle · PostgreSQL 17 + pgvector · Valkey · Yjs/Hocuspocus · Vercel AI SDK

Every dependency is permissively licensed. CI fails on copyleft.

## Development

```bash
pnpm install
pnpm db:migrate
pnpm dev
```

Node 22+, pnpm 10+, Docker.

## Contributing

Not yet open to contributions — the foundation is still moving weekly. Watch the repo; a roadmap and good-first-issues land at Phase 4.

One rule that will not change: **no code from copyleft-licensed projects enters this repository.** See [`NOTICE`](NOTICE).

## License

Apache-2.0. Yours to run, modify, and deploy — commercially or otherwise.
