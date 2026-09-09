#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

import { type McpToolSpec, createInstance } from './client.js';
import { PROMPTS } from './prompts.js';
import { RESOURCES } from './resources.js';
import { callTool, descriptionFor, schemaFor } from './tools.js';

/**
 * SprintWire over MCP (PROJECT.md §8).
 *
 * Claude Desktop spawns this on the person's own machine and speaks to it over
 * stdin and stdout. It reaches a SprintWire instance over HTTP with an API
 * token, which means every capability it has arrives through the same procedure
 * layer the web app uses — an agent here is bounded by `agentCan` and by
 * confirm-before-write without a line of either being restated in this app.
 *
 * ## What is not here yet
 *
 * The streamable HTTP transport, and with it OAuth 2.1. That is what claude.ai
 * remote connectors need; stdio with a workspace API token is what Claude
 * Desktop and Claude Code need, and it is the transport the launch
 * demonstration uses. Splitting them was deliberate: an OAuth authorisation
 * server is not a smaller piece of work than this whole file, and half of one
 * is worse than none.
 *
 * ## Nothing may be written to stdout
 *
 * stdout is the protocol. A stray `console.log` anywhere in this process — or
 * in anything it imports — corrupts the stream, and the symptom is Claude
 * Desktop reporting the server as failed with no further detail. Diagnostics go
 * to stderr, which is where Claude Desktop's logs read from.
 */

const NAME = 'sprintwire';
const VERSION = '0.1.0';

interface Config {
  baseUrl: string;
  token: string;
  workspaceId: string;
}

/**
 * Configuration, from the environment.
 *
 * All three are required and there are no defaults, because every plausible
 * default is wrong in a way that fails late: a guessed base URL produces a DNS
 * error, and a missing workspace produces a 404 from the first tool call rather
 * than a message at startup.
 */
function readConfig(): Config {
  const baseUrl = process.env.SPRINTWIRE_URL;
  const token = process.env.SPRINTWIRE_TOKEN;
  const workspaceId = process.env.SPRINTWIRE_WORKSPACE_ID;

  const missing = [
    !baseUrl && 'SPRINTWIRE_URL',
    !token && 'SPRINTWIRE_TOKEN',
    !workspaceId && 'SPRINTWIRE_WORKSPACE_ID',
  ].filter(Boolean);

  if (missing.length > 0 || !baseUrl || !token || !workspaceId) {
    process.stderr.write(
      [
        `sprintwire-mcp: missing ${missing.join(', ')}.`,
        '',
        'Add this to claude_desktop_config.json under "mcpServers":',
        '',
        '  "sprintwire": {',
        '    "command": "npx",',
        '    "args": ["-y", "@sprintwire/mcp"],',
        '    "env": {',
        '      "SPRINTWIRE_URL": "https://sprintwire.example.com",',
        '      "SPRINTWIRE_TOKEN": "swk_live_…",',
        '      "SPRINTWIRE_WORKSPACE_ID": "…"',
        '    }',
        '  }',
        '',
        'If npx cannot find the package, point "command" at "node" and "args" at',
        'your checkout: ["/path/to/sprintwire/apps/mcp/dist/index.js"].',
        '',
        'Create the token in Settings → API tokens. It carries your own permissions,',
        'narrowed further because it acts as an agent.',
        '',
      ].join('\n'),
    );
    process.exit(1);
  }

  return { baseUrl, token, workspaceId };
}

async function main(): Promise<void> {
  const config = readConfig();
  process.stderr.write(`sprintwire-mcp: starting against ${config.baseUrl}
`);
  const instance = createInstance(config);

  // Fetched from the instance rather than compiled in. A binary built against a
  // different version of the router would advertise tools the server does not
  // have, and the failure would be a model choosing one and getting a 404 it
  // cannot explain.
  let tools: McpToolSpec[] = [];
  let workspaceName = 'this workspace';

  try {
    const listed = await instance.tools();
    tools = listed.tools;
    workspaceName = listed.workspace.name;
    process.stderr.write(
      `sprintwire-mcp: connected to ${config.baseUrl} as ${listed.workspace.slug} (${tools.length} tools)\n`,
    );
  } catch (error) {
    process.stderr.write(
      `sprintwire-mcp: could not connect to ${config.baseUrl}. ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  }

  const byName = new Map(tools.map((tool) => [tool.name, tool]));

  const server = new Server(
    { name: NAME, version: VERSION },
    { capabilities: { tools: {}, resources: {}, prompts: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((tool) => ({
      name: tool.name,
      description: descriptionFor(tool),
      inputSchema: schemaFor(tool),
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const tool = byName.get(request.params.name);

    if (!tool) {
      // Answered rather than thrown: a model that picked a stale name can
      // correct itself, where a protocol error ends the exchange.
      return {
        isError: true,
        content: [
          { type: 'text' as const, text: `There is no tool called ${request.params.name}.` },
        ],
      };
    }

    const result = await callTool(instance, tool, request.params.arguments ?? {});
    return { isError: result.isError, content: [{ type: 'text' as const, text: result.content }] };
  });

  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: RESOURCES.map((resource) => ({
      uri: resource.uri,
      name: resource.name,
      description: `${resource.description} (${workspaceName})`,
      mimeType: resource.mimeType,
    })),
  }));

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const resource = RESOURCES.find((candidate) => candidate.uri === request.params.uri);
    if (!resource) throw new Error(`No resource at ${request.params.uri}`);

    const contents = await resource.read(instance);
    return {
      contents: [
        {
          uri: resource.uri,
          mimeType: resource.mimeType,
          text: JSON.stringify(contents, null, 2),
        },
      ],
    };
  });

  server.setRequestHandler(ListPromptsRequestSchema, async () => ({
    prompts: PROMPTS.map((prompt) => ({
      name: prompt.name,
      description: prompt.description,
      arguments: prompt.arguments,
    })),
  }));

  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    const prompt = PROMPTS.find((candidate) => candidate.name === request.params.name);
    if (!prompt) throw new Error(`No prompt called ${request.params.name}`);

    return {
      description: prompt.description,
      messages: [
        {
          role: 'user' as const,
          content: { type: 'text' as const, text: prompt.build(request.params.arguments ?? {}) },
        },
      ],
    };
  });

  await server.connect(new StdioServerTransport());
}

main().catch((error: unknown) => {
  // stderr, never stdout. See the note above: stdout is the protocol.
  process.stderr.write(
    `sprintwire-mcp: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exit(1);
});
