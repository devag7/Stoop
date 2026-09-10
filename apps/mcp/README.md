# @sprintwire/mcp

The MCP server for [SprintWire](https://github.com/devag7/sprintwire) — a
self-hosted work platform where tasks, chat and documents are one object graph.

It bridges Claude to your instance over stdio, so Claude Desktop and Claude
Code can plan sprints, triage backlogs, read a channel and create work items
without a browser open.

## Use it

Create a workspace API token in **Settings → AI**, then add this to
`claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "sprintwire": {
      "command": "npx",
      "args": ["-y", "@sprintwire/mcp"],
      "env": {
        "SPRINTWIRE_URL": "https://sprintwire.example.com",
        "SPRINTWIRE_TOKEN": "swk_live_…",
        "SPRINTWIRE_WORKSPACE_ID": "…"
      }
    }
  }
}
```

All three variables are required and the server refuses to start without them,
naming the ones that are missing — a half-configured bridge that starts and
then fails on every call is worse than one that does not start.

Running a local build instead of the published package:

```json
{ "command": "node", "args": ["/path/to/sprintwire/apps/mcp/dist/index.js"] }
```

## What it can do

Tools are not written here. They are derived from the SprintWire API: every
procedure that opts in with `.meta({ ai })` becomes a tool, with its schema
taken from the procedure's own input validator. Nothing about a tool is
defined twice, so the tool list cannot drift out of sync with the API.

## What it cannot do

The token acts as an **agent**, not as you. It is narrower than your own role,
and three things stay out of reach however senior the person who minted it:
inviting members, managing other agents, and writing automations. Authority
that outlives the conversation is not something a conversation may create.

Every write proposes a diff and stops. Approving it is an act of a human in
the SprintWire UI, bound to that exact tool and those exact arguments,
single-use, and recorded in an audit log.

## Licence

Apache-2.0.
