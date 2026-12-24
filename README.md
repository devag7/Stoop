<div align="center">

# Stoop

**Open-source team chat. A cheaper Slack you can also run yourself.**

Channels, threads, DMs, huddles, shared docs and an AI assistant that Claude can operate over MCP.

[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![Status](https://img.shields.io/badge/status-beta-yellow)](docs/PROJECT.md)

</div>

---

> **Beta.** Self-hosting works today: it installs, it runs, and the features below
> are built and tested. The hosted service at `stoop.devshipit.com` is not open yet;
> it launches once sign-in and chat run in the cloud. It has not been used by a team
> other than its author, so keep the backups the installer sets up for you. The
> full specification is in [`docs/PROJECT.md`](docs/PROJECT.md).

## What this is

Stoop is team chat for teams that like Slack and not its bill. It does the things
a team uses every day: channels and threads, direct messages, a quick call, files,
search, a document written together. It adds an AI assistant that can act in the
workspace, and asks before it changes anything.

It comes two ways:

- **Hosted**, at `stoop.devshipit.com` (opening soon): free for now. Paid plans are
  not on sale yet; Pro is planned at $4 (₹349) and Business at $8 (₹699) per person
  per month. The planned plans live in
  [`packages/shared/src/plans.ts`](packages/shared/src/plans.ts).
- **Self-hosted, free**, with every feature and no seat limits. The same code,
  Apache-2.0.

## Install

```bash
curl -fsSL https://raw.githubusercontent.com/devag7/stoop/main/infra/install.sh | bash
```

Four containers: the app, Postgres, the sign-in server (Supabase Auth) and
MinIO for files; Valkey is optional, for more than one app replica. No accounts
anywhere else. The AI assistant is optional and uses your own provider key, or a
local model through Ollama.

You need Docker and a server with 2 GB of memory for a small team. See
[`infra/README.md`](infra/README.md) for upgrades, backups and adding a domain.
Hosting guides: [free, on Oracle's always-free ARM machine](docs/deploy/free.md)
(with the catches spelled out) or [on AWS](docs/deploy/aws.md).

## What is in it

| | |
| --- | --- |
| Chat | Channels (public and private), DMs, threads, reactions, mentions (people, `@team`, `@channel`), pins, channel bookmarks, per-channel notification level, drafts that survive closing the tab, scheduled messages, slash commands, search with `from:`, `in:`, `has:`, `before:` and `after:` |
| Huddles | Voice and screen sharing in any channel, up to six people. Browsers connect to each other directly, so the media never touches the server. No camera video yet |
| You | Status with an expiry, do not disturb that holds notifications rather than dropping them, saved messages with reminders, one activity inbox |
| Docs | Collaborative documents with live cursors, linked to the conversation |
| AI | Anthropic, Google and any OpenAI-compatible endpoint including Ollama · confirm-before-write · per-workspace spend caps · scheduled agents · an MCP server for Claude |
| Security | Row-level security forced on every table that belongs to a workspace, and a migration that refuses to run if a new one has no policy · provider keys encrypted per row · rate limits · an audit row per agent turn |

**Not built yet:** importing from Slack, MCP over HTTP (claude.ai connectors need
it), native mobile apps, and the hosted service's sign-in and billing. The plan is
in [`docs/PROJECT.md`](docs/PROJECT.md).

## Connect Claude

Stoop ships an MCP server over **stdio**, so Claude Desktop and Claude Code can
catch you up on a channel, find a decision and draft replies without a browser
open. `@stoop/mcp` is not on npm yet, so build it from a checkout first
(`pnpm install`, then `pnpm --filter @stoop/mcp build`). Create a workspace API
token in Settings → AI; that screen gives you this block with the values filled
in, apart from the path to your checkout.

```json
{
  "mcpServers": {
    "stoop": {
      "command": "node",
      "args": ["/path/to/stoop/apps/mcp/dist/index.js"],
      "env": {
        "STOOP_URL": "https://your-instance.example.com",
        "STOOP_TOKEN": "stp_live_…",
        "STOOP_WORKSPACE_ID": "…"
      }
    }
  }
}
```

Once `@stoop/mcp` is published on npm, `"command": "npx"` with
`"args": ["-y", "@stoop/mcp"]` will replace the local build.

Three rules hold for everything Claude does. They are enforced by the code, not
by a prompt:

- **It calls the same procedures you do.** One tRPC layer is the only path to the
  database, for the web app, the assistant, MCP and the schedulers alike.
- **A token acts as an agent, not as you.** It can never invite a member, manage
  another agent or create an automation, however senior the person who made it.
- **Writes wait for you.** A change is proposed and stops. A person approves that
  exact change once, and the approval is recorded.

### Huddles and your network

On one office network, or between two machines behind ordinary home routers,
browsers find each other with no help. Behind strict firewalls they need a relay:
set `STOOP_ICE_SERVERS` to your own STUN and TURN servers. It is empty by default
on purpose, so a self-hosted install does not send its addresses to a third party
out of the box.

## Stack

TypeScript end to end · Next.js 15 · tRPC v11 · Drizzle · PostgreSQL 17 +
pgvector · Valkey · Yjs/Hocuspocus · `@modelcontextprotocol/sdk`. Every
dependency is permissively licensed, and CI fails on copyleft.

## Development

```bash
pnpm install
pnpm build
pnpm db:migrate
pnpm --filter @stoop/db seed
pnpm dev
```

Node 22+, pnpm 10+, Docker. [`SETUP.md`](SETUP.md) walks through it in plain
language. `pnpm test` runs the unit and integration tests; `pnpm test:e2e` runs
the browser tests against their own stack.

The seed makes a chat workspace, "Acme Product", with #general, #random and
#design, and two people: `dev@stoop.local` (owner) and `ada@stoop.local`
(member), password `stoop-dev-pass`. Sign in as each in two browsers to try DMs,
threads and huddles. These accounts are for development only; the seed refuses
to run in production.

## Contributing

Issues and discussion are welcome. Pull requests are not being merged yet: the
foundation still moves week to week.

One rule that will not change: **no code from copyleft-licensed projects enters
this repository.** See [`NOTICE`](NOTICE).

## License

Apache-2.0. Yours to run, change and deploy, commercially or otherwise.
