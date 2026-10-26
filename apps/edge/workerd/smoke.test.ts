/**
 * The edge, running in the real Workers runtime (`wrangler dev` → workerd),
 * against a stand-in for the app that checks every signature it receives.
 *
 * This is what the Node tests cannot show: that the Durable Object glue —
 * hibernatable sockets, attachments, SQLite, alarms, routing — does what the
 * pure cores assume it does.
 *
 * `pnpm --filter @sprintwire/edge test:workerd`
 */

import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { type IncomingMessage, type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import {
  APP_INTERNAL_PATHS,
  SIGNATURE_HEADER,
  base64UrlDecode,
  createEvent,
  createHttpBus,
  generateTicketKeys,
  importTicketPrivateKey,
  issueTicket,
  signedFetch,
  topics,
  verifyInternalRequest,
} from '@sprintwire/realtime';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import * as Y from 'yjs';

const WS = '0a000000-0000-4000-8000-0000000000aa';
const DOC = '0d000000-0000-4000-8000-0000000000dd';
const CHANNEL = '0c000000-0000-4000-8000-0000000000cc';
const SECRET_CHANNEL = '0c000000-0000-4000-8000-0000000000ee';
const ALICE = 'alice';
const APP_ORIGIN = 'http://app.test';
const SECRET = randomBytes(32).toString('hex');
const EDGE_PORT = 8787 + Math.floor(Math.random() * 500);

let app: Server;
let edge: ChildProcess;
let edgeUrl: string;
let signKey: CryptoKey;
const appCalls: { path: string; body: Record<string, unknown> }[] = [];
let savedState: Uint8Array | null = null;

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => resolve(body));
  });
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 15_000): Promise<void> {
  const started = Date.now();
  while (!(await check())) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

beforeAll(async () => {
  const keys = await generateTicketKeys();
  signKey = await importTicketPrivateKey(keys.privateKey);

  // The stand-in app: answers the edge's internal calls, and refuses unsigned ones.
  app = createServer(async (request, response) => {
    const body = await readBody(request);
    const path = new URL(request.url ?? '/', 'http://x').pathname;
    const signed = await verifyInternalRequest(
      SECRET,
      request.headers[SIGNATURE_HEADER] as string,
      {
        method: request.method ?? 'POST',
        path,
        body,
      },
    );
    if (!signed) {
      response.writeHead(401).end();
      return;
    }
    const json = JSON.parse(body || '{}') as Record<string, unknown>;
    appCalls.push({ path, body: json });
    response.setHeader('content-type', 'application/json');
    switch (path) {
      case APP_INTERNAL_PATHS.authorize:
        response.end(JSON.stringify({ allowed: json.channelId === CHANNEL }));
        return;
      case APP_INTERNAL_PATHS.collabLoad:
        response.end(JSON.stringify({ state: null }));
        return;
      case APP_INTERNAL_PATHS.collabSave:
        savedState = base64UrlDecode(String(json.state));
        response.end('{}');
        return;
      case APP_INTERNAL_PATHS.tick:
        response.end(JSON.stringify({ nextDueAt: null, more: false }));
        return;
      default:
        response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', () => resolve()));
  const apiOrigin = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;

  const env = { ...process.env, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' };
  edge = spawn(
    'npx',
    [
      'wrangler',
      'dev',
      '--port',
      String(EDGE_PORT),
      '--ip',
      '127.0.0.1',
      '--var',
      `APP_ORIGIN:${APP_ORIGIN}`,
      '--var',
      `API_ORIGIN:${apiOrigin}`,
      '--var',
      `EDGE_TICKET_PUBLIC_KEY:${keys.publicKey}`,
      '--var',
      `EDGE_INTERNAL_KEY:${SECRET}`,
      '--persist-to',
      `.wrangler/smoke-${EDGE_PORT}`,
    ],
    { cwd: new URL('..', import.meta.url).pathname, env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let output = '';
  edge.stdout?.on('data', (chunk) => {
    output += chunk;
  });
  edge.stderr?.on('data', (chunk) => {
    output += chunk;
  });
  edgeUrl = `http://127.0.0.1:${EDGE_PORT}`;
  if (process.env.SMOKE_VERBOSE) edge.stdout?.on('data', (c) => process.stdout.write(c));
  if (process.env.SMOKE_VERBOSE) edge.stderr?.on('data', (c) => process.stderr.write(c));
  try {
    await waitFor(async () => {
      try {
        return (await fetch(`${edgeUrl}/health`)).ok;
      } catch {
        return false;
      }
    }, 90_000);
  } catch (error) {
    throw new Error(`wrangler dev did not start:\n${output.slice(-3000)}`, { cause: error });
  }
}, 120_000);

afterAll(async () => {
  edge?.kill('SIGTERM');
  await new Promise<void>((resolve) => app?.close(() => resolve()));
});

/** A socket as the browser opens it: from the app's origin. */
function openSocket(path: string): WebSocket {
  return new WebSocket(`${edgeUrl.replace('http', 'ws')}${path}`, { origin: APP_ORIGIN });
}

function frames(socket: WebSocket): {
  all: unknown[];
  next: (match: (f: never) => boolean) => Promise<unknown>;
} {
  const all: unknown[] = [];
  socket.on('message', (data) => all.push(JSON.parse(String(data))));
  return {
    all,
    next: async (match) => {
      await waitFor(() => all.some((f) => match(f as never)));
      return all.find((f) => match(f as never));
    },
  };
}

describe('realtime on the edge', () => {
  it('refuses an upgrade from another site', async () => {
    const socket = new WebSocket(`${edgeUrl.replace('http', 'ws')}/realtime?ws=${WS}`, {
      origin: 'http://evil.test',
    });
    const status = await new Promise<number>((resolve) =>
      socket.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0)),
    );
    expect(status).toBe(403);
  });

  it('closes a socket whose ticket is forged', async () => {
    const socket = openSocket(`/realtime?ws=${WS}`);
    await new Promise((resolve) => socket.on('open', resolve));
    socket.send(JSON.stringify({ t: 'auth', ticket: 'forged.ticket' }));
    const started = Date.now();
    const closed = await new Promise<{ code: number; reason: string }>((resolve) =>
      socket.on('close', (code, reason) => resolve({ code, reason: String(reason) })),
    );
    // Refused on the spot, not left for the ten-second no-ticket deadline.
    expect(closed).toEqual({ code: 4401, reason: 'invalid ticket' });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('authenticates by ticket, authorizes channels through the app, and delivers published events', async () => {
    const socket = openSocket(`/realtime?ws=${WS}`);
    const received = frames(socket);
    await new Promise((resolve) => socket.on('open', resolve));
    socket.send(
      JSON.stringify({
        t: 'auth',
        ticket: await issueTicket(signKey, { aud: 'realtime', uid: ALICE, sid: 's1', ws: WS }),
      }),
    );
    expect(await received.next((f: { t: string }) => f.t === 'ready')).toMatchObject({
      userId: ALICE,
      iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }],
    });

    socket.send(
      JSON.stringify({ t: 'subscribe', id: 'no', topic: topics.channel(WS, SECRET_CHANNEL) }),
    );
    expect(await received.next((f: { id?: string }) => f.id === 'no')).toMatchObject({
      code: 'forbidden',
    });
    socket.send(JSON.stringify({ t: 'subscribe', id: 'yes', topic: topics.channel(WS, CHANNEL) }));
    expect(await received.next((f: { id?: string }) => f.id === 'yes')).toMatchObject({ t: 'ack' });
    expect(appCalls.filter((c) => c.path === APP_INTERNAL_PATHS.authorize)).toHaveLength(2);

    // The app's side of publishing: the real HTTP bus, signed.
    const bus = createHttpBus({ url: `${edgeUrl}/internal/publish`, secret: SECRET });
    const message = createEvent({
      workspaceId: WS,
      topic: topics.channel(WS, CHANNEL),
      type: 'message.created',
      seq: 7,
      payload: { id: 'm1' },
    });
    await bus.publishMany([message]);
    expect(await received.next((f: { t: string }) => f.t === 'event')).toEqual({
      t: 'event',
      event: message,
    });
    socket.close();
  });

  it('refuses an unsigned publish', async () => {
    const response = await fetch(`${edgeUrl}/internal/publish`, {
      method: 'POST',
      body: JSON.stringify({ events: [{}] }),
    });
    expect(response.status).toBe(401);
  });
});

describe('collaborative documents on the edge', () => {
  it('edits through the real provider and saves through the app', async () => {
    const OriginSocket = class extends WebSocket {
      constructor(url: string, protocols?: string | string[]) {
        super(url, protocols, { origin: APP_ORIGIN });
      }
    };
    const document = new Y.Doc();
    // Built explicitly: given only to the provider, the polyfill is not passed
    // down and Node's own WebSocket (which sends no Origin) is used instead.
    const websocketProvider = new HocuspocusProviderWebsocket({
      url: `${edgeUrl.replace('http', 'ws')}/collab?room=${WS}:${DOC}`,
      WebSocketPolyfill: OriginSocket as never,
    });
    const provider = new HocuspocusProvider({
      websocketProvider,
      name: `${WS}:${DOC}`,
      document,
      token: await issueTicket(signKey, { aud: 'collab', uid: ALICE, sid: 's1', ws: WS, doc: DOC }),
    });
    try {
      await waitFor(() => provider.isSynced);
      document.getText('body').insert(0, 'written at the edge');
      await waitFor(() => !provider.hasUnsyncedChanges);
      await waitFor(() => savedState !== null);
      const check = new Y.Doc();
      Y.applyUpdate(check, savedState as Uint8Array);
      expect(check.getText('body').toString()).toBe('written at the edge');
      expect(appCalls.find((c) => c.path === APP_INTERNAL_PATHS.collabSave)?.body).toMatchObject({
        uid: ALICE,
        ws: WS,
        doc: DOC,
      });
    } finally {
      provider.destroy();
      websocketProvider.destroy();
    }
  }, 30_000);
});

describe('the scheduler clock', () => {
  it('runs a tick soon after the app pokes it', async () => {
    const before = appCalls.filter((c) => c.path === APP_INTERNAL_PATHS.tick).length;
    const response = await signedFetch(SECRET, `${edgeUrl}/internal/ticker`, {
      at: new Date(Date.now() + 500).toISOString(),
    });
    expect(response.status).toBe(204);
    await waitFor(() => appCalls.filter((c) => c.path === APP_INTERNAL_PATHS.tick).length > before);
  }, 20_000);
});
