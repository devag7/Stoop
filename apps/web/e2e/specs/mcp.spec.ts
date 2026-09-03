import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';

import { API_ORIGIN } from '../env';
import { expect, test } from '../fixtures';

/**
 * SprintWire over MCP, driven the way Claude Desktop drives it.
 *
 * The binary is spawned as a child process and spoken to over stdin and stdout
 * in real JSON-RPC — no in-process shortcut, because the two things most likely
 * to be wrong are exactly the ones a shortcut hides: whether the process starts
 * at all with the environment it is given, and whether anything pollutes stdout.
 * stdout *is* the protocol here, so a single stray `console.log` anywhere in the
 * process or its imports corrupts the stream, and Claude Desktop reports that as
 * "server failed" with no further detail.
 *
 * This is the Phase 4 exit criterion minus the model: connect, list what can be
 * done, read context, and have a change stop and ask for approval.
 */

interface Rpc {
  send(method: string, params?: unknown): Promise<Record<string, unknown>>;
  stderr(): string;
  close(): void;
}

function startMcp(env: Record<string, string>): Rpc {
  const child = spawn(process.execPath, [resolve(process.cwd(), '../../apps/mcp/dist/index.js')], {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const pending = new Map<number, (value: Record<string, unknown>) => void>();
  let errors = '';
  let id = 0;

  child.stderr.on('data', (chunk: Buffer) => {
    errors += chunk.toString('utf8');
  });

  createInterface({ input: child.stdout }).on('line', (line) => {
    if (!line.trim()) return;
    // A line that is not JSON means something wrote to stdout that was not the
    // protocol, which is the failure this test exists to catch.
    const message = JSON.parse(line) as {
      id?: number;
      result?: Record<string, unknown>;
      error?: unknown;
    };
    if (typeof message.id === 'number') {
      pending.get(message.id)?.(
        (message.result ?? { error: message.error }) as Record<string, unknown>,
      );
      pending.delete(message.id);
    }
  });

  return {
    send(method, params) {
      const requestId = ++id;
      return new Promise((resolveWith, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`${method} timed out. stderr:\n${errors}`)),
          20_000,
        );
        pending.set(requestId, (value) => {
          clearTimeout(timer);
          resolveWith(value);
        });
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params: params ?? {} })}\n`,
        );
      });
    },
    stderr: () => errors,
    close: () => child.kill(),
  };
}

test.describe('mcp', () => {
  test('Claude connects, sees the tools, reads context, and is stopped by an approval', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    test.slow();
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);

    // A token, created the way a person creates one — through the procedure,
    // with a real session. Before `apiToken.create` existed there was no way to
    // do this at all, and the MCP server could not be configured by anybody
    // using the product.
    const minted = await page.request.post('/api/trpc/apiToken.create', {
      data: { json: { workspaceId: workspace.id, name: 'Claude Desktop' } },
    });
    expect(minted.ok()).toBe(true);
    const token = (await minted.json()).result.data.json.token as string;
    expect(token).toMatch(/^swk_live_/);

    const mcp = startMcp({
      SPRINTWIRE_URL: API_ORIGIN,
      SPRINTWIRE_TOKEN: token,
      SPRINTWIRE_WORKSPACE_ID: workspace.id,
    });

    try {
      const initialized = await mcp.send('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'e2e', version: '0' },
      });
      expect(initialized.serverInfo).toMatchObject({ name: 'sprintwire' });

      // The tool list comes from the instance, not from this binary's build, so
      // it is the server's own registry every time.
      const listed = (await mcp.send('tools/list')) as {
        tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>;
      };
      expect(listed.tools.length).toBeGreaterThan(30);

      const create = listed.tools.find((tool) => tool.name === 'workItem_create');
      expect(create).toBeTruthy();
      // A change says so up front, so the model can tell the person before it
      // makes the call rather than reporting a failure afterwards.
      expect(create?.description).toContain('wait for the person to approve');
      // And the workspace is never offered as an argument: the connection
      // decided it, and every value a model could invent is wrong.
      expect(Object.keys(create?.inputSchema.properties as object)).not.toContain('workspaceId');

      // A read runs straight through.
      const projects = (await mcp.send('tools/call', {
        name: 'project_list',
        arguments: {},
      })) as { isError?: boolean; content: Array<{ text: string }> };
      expect(projects.isError).toBeFalsy();
      expect(() => JSON.parse(projects.content[0]?.text ?? '')).not.toThrow();

      // A write stops and asks, which is §7 rule 3 reaching a surface that has
      // no UI to render a diff into.
      const attempted = (await mcp.send('tools/call', {
        name: 'project_create',
        arguments: { name: 'Invented by a model', key: 'MDL' },
      })) as { isError?: boolean; content: Array<{ text: string }> };

      expect(attempted.isError).toBe(true);
      expect(attempted.content[0]?.text).toContain('needs approval');
      expect(attempted.content[0]?.text).toContain('Nothing has changed yet');

      // Resources and prompts are advertised.
      const resources = (await mcp.send('resources/list')) as { resources: Array<{ uri: string }> };
      expect(resources.resources.map((entry) => entry.uri)).toContain('sprintwire://projects');

      const read = (await mcp.send('resources/read', { uri: 'sprintwire://projects' })) as {
        contents: Array<{ text: string }>;
      };
      expect(() => JSON.parse(read.contents[0]?.text ?? '')).not.toThrow();

      const prompts = (await mcp.send('prompts/list')) as { prompts: Array<{ name: string }> };
      expect(prompts.prompts.map((entry) => entry.name)).toEqual(
        expect.arrayContaining(['plan_sprint', 'standup', 'triage_backlog', 'retro']),
      );

      const prompt = (await mcp.send('prompts/get', {
        name: 'plan_sprint',
        arguments: { project: 'Platform' },
      })) as { messages: Array<{ content: { text: string } }> };
      expect(prompt.messages[0]?.content.text).toContain('Platform');

      // Nothing wrote to stdout that was not the protocol — every line parsed
      // as JSON above, or this test would have thrown on the first one.
      expect(mcp.stderr()).toContain('connected to');
    } finally {
      mcp.close();
    }
  });

  test('refuses to start without being told where to connect', async () => {
    // A guessed default would produce a DNS error at the first tool call rather
    // than a message when the process starts, and Claude Desktop shows the
    // former as nothing at all.
    const mcp = startMcp({
      SPRINTWIRE_URL: '',
      SPRINTWIRE_TOKEN: '',
      SPRINTWIRE_WORKSPACE_ID: '',
    });

    await new Promise((done) => setTimeout(done, 1_500));
    expect(mcp.stderr()).toContain('SPRINTWIRE_URL');
    expect(mcp.stderr()).toContain('claude_desktop_config.json');
    mcp.close();
  });
});
