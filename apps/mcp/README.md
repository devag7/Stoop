# @stoop/mcp

The MCP server for [Stoop](https://github.com/devag7/stoop), open-source team
chat you can host yourself.

It bridges Claude to your workspace over stdio, so Claude Desktop and Claude
Code can catch you up on what you missed, digest a channel, find where a
decision was made and draft a reply, without a browser open.

## Use it

Create a workspace API token in **Settings → AI**, then add this to
`claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "stoop": {
      "command": "npx",
      "args": ["-y", "@stoop/mcp"],
      "env": {
        "STOOP_URL": "https://stoop.example.com",
        "STOOP_TOKEN": "stp_live_…",
        "STOOP_WORKSPACE_ID": "…"
      }
    }
  }
}
```

All three variables are required and the server refuses to start without them,
naming the ones that are missing — a half-configured bridge that starts and
then fails on every call is worse than one that does not start.

Not on npm under this name yet (it is published at launch); until then use a
local build:

```json
{ "command": "node", "args": ["/path/to/stoop/apps/mcp/dist/index.js"] }
```

## What it can do

Tools are not written here. They are derived from the Stoop API: every
procedure that opts in with `.meta({ ai })` becomes a tool, with its schema
taken from the procedure's own input validator. Nothing about a tool is
defined twice, so the tool list cannot drift out of sync with the API.

It also offers four prompts: `catch_up`, `channel_digest`, `find_decision` and
`draft_reply`, and resources for the workspace, its channels and its documents.

## What it cannot do

The token acts as an **agent**, not as you. It is narrower than your own role,
and three things stay out of reach however senior the person who minted it:
inviting members, managing other agents, and writing automations. Authority
that outlives the conversation is not something a conversation may create.

Every write proposes a diff and stops. Approving it is an act of a human in
the Stoop UI, bound to that exact tool and those exact arguments,
single-use, and recorded in an audit log.

## Licence

Apache-2.0.
