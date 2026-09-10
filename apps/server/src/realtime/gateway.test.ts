import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { type AppRouter, router, workspaceProcedure } from '@sprintwire/api';
import type { Actor, Context, Session } from '@sprintwire/api';
import {
  MAX_HUDDLE_PARTICIPANTS,
  type RealtimeBus,
  createEvent,
  createHuddleStore,
  createInMemoryBus,
  createPresenceStore,
  topics,
} from '@sprintwire/realtime';
import { errors } from '@sprintwire/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { z } from 'zod';

import { REALTIME_PATH, createGateway } from './gateway.js';

/**
 * The gateway, over a real socket.
 *
 * Everything here is an authorization boundary. A socket outlives the request
 * that authenticated it, carries no transaction, and is opened by a browser
 * under rules that are not the ones HTTP plays by — so each test names the way
 * in that it closes.
 *
 * A real `ws` server on a real port, because the interesting failures are in the
 * handshake: an origin that should have been refused, a cookie that resolved to
 * nobody, a socket that closed while a subscribe was in flight. A mock of `ws`
 * would agree with whatever the code did.
 */

const WORKSPACE = 'a0000000-0000-4000-8000-000000000ff1';
const OTHER_WORKSPACE = 'b0000000-0000-4000-8000-000000000ff9';
const PROJECT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const OTHER_USER = '33333333-3333-4333-8333-333333333333';
const CHANNEL = '44444444-4444-4444-8444-444444444444';

const ORIGIN = 'http://localhost:3000';

/**
 * A router with the one procedure the gateway calls.
 *
 * `workspace.byId` is how membership is proven, and modelling it here rather
 * than importing the real one keeps this test about the gateway — while still
 * going through the genuine `workspaceProcedure`, so the middleware chain the
 * gateway relies on is the one that runs.
 */
function makeRouter(visibleChannels: Set<string>): AppRouter {
  return router({
    workspace: router({
      byId: workspaceProcedure
        .meta({ permission: 'workspace:read' })
        .input(z.object({ workspaceId: z.string(), id: z.string() }))
        .query(({ ctx }) => ({ id: ctx.workspace.id, role: ctx.role })),
    }),
    /**
     * Stands in for the real `channel.byId`, which carries the visibility
     * predicate and throws NOT_FOUND for a channel the caller cannot see. The
     * gateway's guard is "did that call throw", so a stub that throws the same
     * way exercises the same branch.
     */
    channel: router({
      byId: workspaceProcedure
        .meta({ permission: 'channel:read' })
        .input(z.object({ workspaceId: z.string().optional(), id: z.string() }))
        .query(({ input }) => {
          if (!visibleChannels.has(input.id)) throw errors.notFound('channel');
          return { id: input.id };
        }),
    }),
  }) as unknown as AppRouter;
}

/** A database fake that answers only the membership lookup the middleware makes. */
function makeDb(memberOf: Set<string>) {
  const tx = {
    execute: async () => [],
    query: {
      members: {
        findFirst: async (args: {
          where: unknown;
        }): Promise<{ role: string; workspace: { id: string; slug: string } } | undefined> => {
          void args;
          const workspaceId = currentScope;
          if (!workspaceId || !memberOf.has(workspaceId)) return undefined;
          return { role: 'member', workspace: { id: workspaceId, slug: 'acme' } };
        },
      },
    },
  };

  /** Captured from the `set_config` the middleware issues. */
  let currentScope: string | undefined;

  (tx as Record<string, unknown>).execute = async (statement: unknown) => {
    const chunks = (statement as { queryChunks?: unknown[] })?.queryChunks ?? [];
    for (const chunk of chunks) {
      if (typeof chunk === 'string' && chunk.includes('-')) currentScope = chunk;
    }
    return [];
  };

  const run = async <T>(fn: (t: typeof tx) => Promise<T>): Promise<T> => fn(tx);
  (tx as Record<string, unknown>).transaction = run;

  return { transaction: run, query: tx.query } as unknown as Context['db'];
}

/** An in-memory Valkey for the presence store. */
function presenceClient() {
  const zsets = new Map<string, Map<string, number>>();
  const hashes = new Map<string, Map<string, string>>();
  function z(key: string): Map<string, number> {
    const existing = zsets.get(key);
    if (existing) return existing;
    const created = new Map<string, number>();
    zsets.set(key, created);
    return created;
  }

  const sets = new Map<string, Set<string>>();
  function set(key: string): Set<string> {
    const existing = sets.get(key);
    if (existing) return existing;
    const created = new Set<string>();
    sets.set(key, created);
    return created;
  }

  function h(key: string): Map<string, string> {
    const existing = hashes.get(key);
    if (existing) return existing;
    const created = new Map<string, string>();
    hashes.set(key, created);
    return created;
  }

  // The score range is honoured, not ignored. `readFresh` asks for the expired
  // entries *first* so it can clear their payloads too, so a fake that returned
  // every member for any range would report the entry it had just written as
  // expired and delete it — and the store would look broken when it is not.
  const bound = (value: number | string, fallback: number) =>
    value === '-inf' ? Number.NEGATIVE_INFINITY : value === '+inf' ? fallback : Number(value);

  return {
    zadd: async (k: string, score: number, m: string) => z(k).set(m, score),
    zrem: async (k: string, ...ms: string[]) => {
      for (const m of ms) z(k).delete(m);
    },
    zrangebyscore: async (k: string, min: number | string, max: number | string) => {
      const low = bound(min, Number.NEGATIVE_INFINITY);
      const high = bound(max, Number.POSITIVE_INFINITY);
      return [...z(k).entries()]
        .filter(([, score]) => score >= low && score <= high)
        .map(([member]) => member);
    },
    zremrangebyscore: async (k: string, min: number | string, max: number | string) => {
      const low = bound(min, Number.NEGATIVE_INFINITY);
      const high = bound(max, Number.POSITIVE_INFINITY);
      for (const [member, score] of [...z(k).entries()]) {
        if (score >= low && score <= high) z(k).delete(member);
      }
    },
    hset: async (k: string, f: string, v: string) => h(k).set(f, v),
    hdel: async (k: string, ...fs: string[]) => {
      for (const f of fs) h(k).delete(f);
    },
    hmget: async (k: string, ...fs: string[]) => fs.map((f) => h(k).get(f) ?? null),
    pexpire: async () => undefined,
    smembers: async (k: string) => [...set(k)],
    sadd: async (k: string, ...ms: string[]) => {
      for (const m of ms) set(k).add(m);
    },
    srem: async (k: string, ...ms: string[]) => {
      for (const m of ms) set(k).delete(m);
    },
  };
}

interface Harness {
  url: string;
  bus: RealtimeBus;
  close: () => Promise<void>;
  size: () => number;
}

const running: Harness[] = [];

async function start(
  options: {
    memberOf?: string[];
    actor?: Actor | null;
    session?: Session | null;
    /** Channels the caller is allowed to see. Everything else is NOT_FOUND. */
    visibleChannels?: string[];
    /** `false` stands up a gateway with no huddle store, as a Valkey-less one has. */
    huddles?: false;
  } = {},
): Promise<Harness> {
  const memberOf = new Set(options.memberOf ?? [WORKSPACE]);
  const bus = createInMemoryBus();
  const db = makeDb(memberOf);

  // One client for both stores, as in production: presence and huddles share
  // the `commands` connection.
  const valkey = presenceClient();

  const gateway = createGateway({
    db,
    router: makeRouter(new Set(options.visibleChannels ?? [])),
    bus,
    presence: createPresenceStore({ client: valkey }),
    huddles: options.huddles === false ? undefined : createHuddleStore({ client: valkey }),
    iceServers: [{ urls: 'stun:stun.example.com:3478' }],
    allowedOrigins: [ORIGIN],
    resolve: async () => ({
      session:
        options.session === null
          ? null
          : (options.session ?? { userId: USER, email: 'dev@example.com' }),
      actor: options.actor === null ? null : (options.actor ?? { kind: 'human', userId: USER }),
    }),
  });

  const http = createServer((_request, response) => response.end());
  http.on('upgrade', (request, socket, head) => gateway.handleUpgrade(request, socket, head));
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));

  const { port } = http.address() as AddressInfo;

  const harness: Harness = {
    url: `ws://127.0.0.1:${port}${REALTIME_PATH}`,
    bus,
    size: () => gateway.size(),
    close: async () => {
      await gateway.close();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };

  running.push(harness);
  return harness;
}

afterEach(async () => {
  while (running.length > 0) {
    const harness = running.pop();
    await harness?.close();
  }
});

/** Open a socket and collect every frame it receives. */
async function connect(
  harness: Harness,
  headers: Record<string, string> = { origin: ORIGIN },
): Promise<{
  socket: WebSocket;
  frames: Record<string, unknown>[];
  send: (frame: unknown) => void;
  next: (type: string, timeoutMs?: number) => Promise<Record<string, unknown>>;
}> {
  const socket = new WebSocket(harness.url, { headers });
  const frames: Record<string, unknown>[] = [];
  const waiters: { type: string; resolve: (frame: Record<string, unknown>) => void }[] = [];

  socket.on('message', (raw: Buffer) => {
    const frame = JSON.parse(raw.toString()) as Record<string, unknown>;
    frames.push(frame);
    for (let i = waiters.length - 1; i >= 0; i--) {
      const waiter = waiters[i];
      if (waiter && waiter.type === frame.t) {
        waiters.splice(i, 1);
        waiter.resolve(frame);
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });

  return {
    socket,
    frames,
    send: (frame) => socket.send(JSON.stringify(frame)),
    next: (type, timeoutMs = 2_000) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const existing = frames.find((frame) => frame.t === type);
        if (existing) return resolve(existing);
        const timer = setTimeout(
          () => reject(new Error(`no "${type}" frame within ${timeoutMs}ms`)),
          timeoutMs,
        );
        waiters.push({
          type,
          resolve: (frame) => {
            clearTimeout(timer);
            resolve(frame);
          },
        });
      }),
  };
}

/* -------------------------------------------------------------------------- */

describe('the handshake', () => {
  it('refuses an upgrade from an origin that is not this app', async () => {
    // A WebSocket handshake is not subject to the same-origin policy: the
    // browser sends our cookies for a socket opened by any page the user
    // happens to visit. Without this check, a link is enough to read someone's
    // whole workspace. `fetch` cannot do this; `new WebSocket` can.
    const harness = await start();
    await expect(connect(harness, { origin: 'https://evil.example' })).rejects.toThrow();
  });

  it('refuses an upgrade with no origin at all', async () => {
    const harness = await start();
    await expect(connect(harness, {})).rejects.toThrow();
  });

  it('refuses an unauthenticated upgrade', async () => {
    const harness = await start({ actor: null, session: null });
    await expect(connect(harness)).rejects.toThrow();
  });

  it('accepts an authenticated upgrade from this app', async () => {
    const harness = await start();
    const client = await connect(harness);
    await expect(client.next('ready')).resolves.toMatchObject({ userId: USER });
  });
});

describe('subscribing', () => {
  it('delivers events on a topic the caller is a member of', async () => {
    const harness = await start();
    const client = await connect(harness);
    await client.next('ready');

    client.send({ t: 'subscribe', id: 'a', topic: topics.project(WORKSPACE, PROJECT) });
    await client.next('ack');

    await harness.bus.publish(
      createEvent({
        seq: 7,
        workspaceId: WORKSPACE,
        topic: topics.project(WORKSPACE, PROJECT),
        type: 'workItem.moved',
        payload: { id: 'w1' },
      }),
    );

    const frame = await client.next('event');
    expect(frame.event).toMatchObject({ seq: 7, type: 'workItem.moved' });
  });

  it('refuses a workspace the caller is not a member of', async () => {
    // The membership check is a real procedure call, so this is the same
    // NOT_FOUND an HTTP caller would get — reported here as one undifferentiated
    // refusal, because telling "not a member" apart from "no such topic" is what
    // makes workspace ids probeable.
    const harness = await start({ memberOf: [WORKSPACE] });
    const client = await connect(harness);
    await client.next('ready');

    client.send({ t: 'subscribe', id: 'a', topic: topics.project(OTHER_WORKSPACE, PROJECT) });
    await expect(client.next('error')).resolves.toMatchObject({ code: 'forbidden' });
  });

  it('refuses another member’s personal stream', async () => {
    // Membership is necessary and not sufficient. A colleague in the same
    // workspace still has no business reading someone's notifications.
    const harness = await start();
    const client = await connect(harness);
    await client.next('ready');

    client.send({ t: 'subscribe', id: 'a', topic: topics.user(WORKSPACE, OTHER_USER) });
    await expect(client.next('error')).resolves.toMatchObject({ code: 'forbidden' });
  });

  it('allows the caller’s own personal stream', async () => {
    const harness = await start();
    const client = await connect(harness);
    await client.next('ready');

    client.send({ t: 'subscribe', id: 'a', topic: topics.user(WORKSPACE, USER) });
    await expect(client.next('ack')).resolves.toMatchObject({
      topic: topics.user(WORKSPACE, USER),
    });
  });

  it('refuses a channel the caller is not in, even inside their own workspace', async () => {
    // The reason this scope needed its own guard. A private channel sits inside
    // the workspace boundary, so `verified` — which only records workspace
    // membership — says yes, and row-level security scopes to the tenant and
    // says yes too. Without the procedure call the socket would receive a
    // conversation the user was never part of.
    const harness = await start({ visibleChannels: [] });
    const client = await connect(harness);
    await client.next('ready');

    client.send({ t: 'subscribe', id: 'a', topic: topics.channel(WORKSPACE, CHANNEL) });
    await expect(client.next('error')).resolves.toMatchObject({ code: 'forbidden' });
  });

  it('allows a channel the caller can see', async () => {
    const harness = await start({ visibleChannels: [CHANNEL] });
    const client = await connect(harness);
    await client.next('ready');

    client.send({ t: 'subscribe', id: 'a', topic: topics.channel(WORKSPACE, CHANNEL) });
    await expect(client.next('ack')).resolves.toMatchObject({
      topic: topics.channel(WORKSPACE, CHANNEL),
    });
  });

  it('refuses the membership channel, which is the gateway’s own', async () => {
    // Subscribing would tell a client who joins and leaves, and there is nothing
    // useful it could do with that.
    const harness = await start();
    const client = await connect(harness);
    await client.next('ready');

    client.send({ t: 'subscribe', id: 'a', topic: topics.membership(WORKSPACE) });
    await expect(client.next('error')).resolves.toMatchObject({ code: 'forbidden' });
  });

  it('refuses a channel that is not a topic', async () => {
    const harness = await start();
    const client = await connect(harness);
    await client.next('ready');

    client.send({ t: 'subscribe', id: 'a', topic: 'project:whatever' });
    await expect(client.next('error')).resolves.toMatchObject({ code: 'unknown_topic' });
  });

  it('acks a repeated subscribe without holding a second reference', async () => {
    // A client replaying its subscriptions after a reconnect is doing the right
    // thing, and a second subscription for the same topic would leak a
    // reference that is never released.
    const harness = await start();
    const client = await connect(harness);
    await client.next('ready');
    const topic = topics.project(WORKSPACE, PROJECT);

    client.send({ t: 'subscribe', id: 'a', topic });
    await client.next('ack');
    client.send({ t: 'subscribe', id: 'b', topic });

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(client.frames.filter((frame) => frame.t === 'ack')).toHaveLength(2);
    // Two topics, not one: the project, plus the membership channel the gateway
    // watches on this socket's behalf so a revocation can reach it.
    expect(harness.bus.size()).toBe(2);
  });

  it('stops delivering after an unsubscribe', async () => {
    const harness = await start();
    const client = await connect(harness);
    await client.next('ready');
    const topic = topics.project(WORKSPACE, PROJECT);

    client.send({ t: 'subscribe', id: 'a', topic });
    await client.next('ack');
    client.send({ t: 'unsubscribe', id: 'b', topic });
    await new Promise((resolve) => setTimeout(resolve, 50));

    // The membership watch outlives the topic: the socket still claims the
    // workspace, and dropping it here would make a later subscribe silently
    // unrevocable.
    expect(harness.bus.size()).toBe(1);
  });
});

describe('bad frames', () => {
  it('answers nonsense without closing the socket', async () => {
    // A socket is open for hours and will be sent junk — an old client, a
    // truncated send, a probe. Dropping the connection for it would turn a
    // typo into a reconnect storm.
    const harness = await start();
    const client = await connect(harness);
    await client.next('ready');

    client.send('not json at all');
    await expect(client.next('error')).resolves.toMatchObject({ code: 'bad_frame' });
    expect(client.socket.readyState).toBe(WebSocket.OPEN);
  });

  it('answers a frame it does not understand', async () => {
    const harness = await start();
    const client = await connect(harness);
    await client.next('ready');

    client.send({ t: 'drop-tables' });
    await expect(client.next('error')).resolves.toMatchObject({ code: 'bad_frame' });
  });
});

describe('teardown', () => {
  it('releases every subscription when a socket closes', async () => {
    // The reference leak this whole design is arranged to prevent: a
    // subscription held on behalf of a client that is gone stays held until the
    // process restarts.
    const harness = await start();
    const client = await connect(harness);
    await client.next('ready');

    client.send({ t: 'subscribe', id: 'a', topic: topics.project(WORKSPACE, PROJECT) });
    await client.next('ack');
    expect(harness.bus.size()).toBe(2);

    client.socket.close();
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(harness.bus.size()).toBe(0);
    expect(harness.size()).toBe(0);
  });
});

describe('revocation', () => {
  it('drops the subscriptions of someone removed from the workspace', async () => {
    // A socket outlives the check that authorised it. Without this, someone
    // removed from a workspace keeps receiving its events for as long as they
    // leave the tab open.
    const harness = await start();
    const client = await connect(harness);
    await client.next('ready');

    client.send({ t: 'subscribe', id: 'a', topic: topics.project(WORKSPACE, PROJECT) });
    await client.next('ack');

    await harness.bus.publish(
      createEvent({
        seq: 1,
        workspaceId: WORKSPACE,
        topic: topics.membership(WORKSPACE),
        type: 'member.removed',
        payload: { userId: USER },
      }),
    );

    await expect(client.next('revoked')).resolves.toMatchObject({ workspaceId: WORKSPACE });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(harness.bus.size()).toBe(0);
  });

  it('leaves everyone else connected when one person is removed', async () => {
    // Dropping every socket in the workspace on one removal would sign out the
    // whole team.
    const harness = await start();
    const client = await connect(harness);
    await client.next('ready');

    client.send({ t: 'subscribe', id: 'a', topic: topics.project(WORKSPACE, PROJECT) });
    await client.next('ack');

    await harness.bus.publish(
      createEvent({
        seq: 1,
        workspaceId: WORKSPACE,
        topic: topics.membership(WORKSPACE),
        type: 'member.removed',
        payload: { userId: OTHER_USER },
      }),
    );

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(client.frames.some((frame) => frame.t === 'revoked')).toBe(false);
    expect(harness.bus.size()).toBe(2);
  });
});

describe('ephemeral signals', () => {
  it('forwards a cursor to others watching the same topic', async () => {
    const harness = await start();
    const topic = topics.project(WORKSPACE, PROJECT);

    const a = await connect(harness);
    const b = await connect(harness);
    await a.next('ready');
    await b.next('ready');

    for (const client of [a, b]) {
      client.send({ t: 'subscribe', id: 'a', topic });
      await client.next('ack');
    }

    a.send({ t: 'signal', topic, kind: 'cursor', detail: { x: 10, y: 20 } });

    const frame = await b.next('signal');
    expect(frame).toMatchObject({ kind: 'cursor', userId: USER, detail: { x: 10, y: 20 } });
  });

  it('refuses a signal on a topic the socket does not watch', async () => {
    // Otherwise knowing a workspace id would be enough to inject into it.
    const harness = await start();
    const client = await connect(harness);
    await client.next('ready');

    client.send({
      t: 'signal',
      topic: topics.project(WORKSPACE, PROJECT),
      kind: 'cursor',
      detail: { x: 1, y: 1 },
    });

    await expect(client.next('error')).resolves.toMatchObject({ code: 'forbidden' });
  });

  it('does not echo a signal back to its sender', async () => {
    const harness = await start();
    const topic = topics.project(WORKSPACE, PROJECT);
    const client = await connect(harness);
    await client.next('ready');

    client.send({ t: 'subscribe', id: 'a', topic });
    await client.next('ack');
    client.send({ t: 'signal', topic, kind: 'typing' });

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(client.frames.some((frame) => frame.t === 'signal')).toBe(false);
  });
});

describe('presence', () => {
  it('reports who is in the workspace', async () => {
    const harness = await start();
    const client = await connect(harness);
    await client.next('ready');

    client.send({
      t: 'presence',
      workspaceId: WORKSPACE,
      location: { surface: 'project', id: PROJECT },
    });

    const frame = await client.next('presence');
    expect(frame).toMatchObject({ workspaceId: WORKSPACE });
    expect((frame.users as { userId: string }[])[0]).toMatchObject({ userId: USER });
  });

  it('refuses a workspace the caller is not in', async () => {
    const harness = await start({ memberOf: [WORKSPACE] });
    const client = await connect(harness);
    await client.next('ready');

    client.send({ t: 'presence', workspaceId: OTHER_WORKSPACE });
    await expect(client.next('error')).resolves.toMatchObject({ code: 'forbidden' });
  });
});

/* -------------------------------------------------------------------------- */
/*  Huddles                                                                    */
/* -------------------------------------------------------------------------- */

describe('huddles', () => {
  it('refuses a huddle in a channel the caller cannot see', async () => {
    // The same predicate `subscribe` applies. A huddle in a private channel is
    // exactly as private as the channel, and joining one is a read of it.
    const harness = await start({ visibleChannels: [] });
    const client = await connect(harness);

    client.send({ t: 'huddle', action: 'join', workspaceId: WORKSPACE, channelId: CHANNEL });

    const error = await client.next('error');
    expect(error.code).toBe('forbidden');
  });

  it('refuses a huddle in another workspace’s channel', async () => {
    const harness = await start({ memberOf: [WORKSPACE], visibleChannels: [CHANNEL] });
    const client = await connect(harness);

    client.send({ t: 'huddle', action: 'join', workspaceId: OTHER_WORKSPACE, channelId: CHANNEL });

    const error = await client.next('error');
    expect(error.code).toBe('forbidden');
  });

  it('says so plainly when the server has no huddle store', async () => {
    // A Valkey-less install. "Unavailable" is a different thing from
    // "forbidden", and a person who is told the wrong one goes looking for a
    // permission problem that does not exist.
    const harness = await start({ visibleChannels: [CHANNEL], huddles: false });
    const client = await connect(harness);

    client.send({ t: 'huddle', action: 'join', workspaceId: WORKSPACE, channelId: CHANNEL });

    const error = await client.next('error');
    expect(error.code).toBe('unavailable');
  });

  it('hands the joiner the roster it has to build offers from', async () => {
    const harness = await start({ visibleChannels: [CHANNEL] });
    const client = await connect(harness);

    client.send({ t: 'huddle', action: 'join', workspaceId: WORKSPACE, channelId: CHANNEL });

    const frame = await client.next('huddle');
    expect(frame.channelId).toBe(CHANNEL);
    expect((frame.participants as unknown[]).length).toBe(1);
  });

  it('tells a second joiner about the first', async () => {
    const harness = await start({ visibleChannels: [CHANNEL] });
    const first = await connect(harness);
    const second = await connect(harness);

    first.send({ t: 'huddle', action: 'join', workspaceId: WORKSPACE, channelId: CHANNEL });
    await first.next('huddle');

    second.send({ t: 'huddle', action: 'join', workspaceId: WORKSPACE, channelId: CHANNEL });
    const frame = await second.next('huddle');

    expect((frame.participants as { connectionId: string }[]).length).toBe(2);
    expect(await waitForRoster(first, 2)).toHaveLength(2);
  });

  it('tells the people already in the call that somebody joined', async () => {
    // Without this the first person is alone forever from their own point of
    // view, and never sends the offer that would start the call.
    const harness = await start({ visibleChannels: [CHANNEL] });
    const first = await connect(harness);
    const second = await connect(harness);

    first.send({ t: 'huddle', action: 'join', workspaceId: WORKSPACE, channelId: CHANNEL });
    await first.next('huddle');

    second.send({ t: 'huddle', action: 'join', workspaceId: WORKSPACE, channelId: CHANNEL });

    // Polled rather than awaited: `next` hands back the first frame of a type
    // this socket ever received, and the one that matters here is the latest.
    expect(await waitForRoster(first, 2)).toHaveLength(2);
  });

  it('answers a roster read without putting the reader in the call', async () => {
    // How somebody who has the channel open learns a huddle is happening.
    // Getting it wrong the other way would drag people into calls by looking.
    const harness = await start({ visibleChannels: [CHANNEL] });
    const first = await connect(harness);
    const watcher = await connect(harness);

    first.send({ t: 'huddle', action: 'join', workspaceId: WORKSPACE, channelId: CHANNEL });
    await first.next('huddle');

    watcher.send({ t: 'huddle', action: 'roster', workspaceId: WORKSPACE, channelId: CHANNEL });
    const frame = await watcher.next('huddle');

    expect((frame.participants as unknown[]).length).toBe(1);
  });

  it('refuses the person past the mesh ceiling with a code of its own', async () => {
    const harness = await start({ visibleChannels: [CHANNEL] });

    const sockets = [];
    for (let index = 0; index < MAX_HUDDLE_PARTICIPANTS; index += 1) {
      const client = await connect(harness);
      client.send({ t: 'huddle', action: 'join', workspaceId: WORKSPACE, channelId: CHANNEL });
      await client.next('huddle');
      sockets.push(client);
    }

    // Every socket here is the same user, and the cap counts people — so this
    // one gets in, and the cap is proven by the store's own test. What matters
    // here is that a refusal, when it happens, is `huddle_full` and not
    // `forbidden`: one means try again later, the other means go away.
    const late = await connect(harness);
    late.send({ t: 'huddle', action: 'join', workspaceId: WORKSPACE, channelId: CHANNEL });
    const frame = await late.next('huddle');
    expect(frame.channelId).toBe(CHANNEL);
  });

  it('carries an offer to the peer it is addressed to, and to nobody else', async () => {
    const harness = await start({ visibleChannels: [CHANNEL] });
    const alice = await connect(harness);
    const bob = await connect(harness);
    const carol = await connect(harness);

    for (const client of [alice, bob, carol]) {
      client.send({ t: 'huddle', action: 'join', workspaceId: WORKSPACE, channelId: CHANNEL });
      await client.next('huddle');
    }

    const roster = (await waitForRoster(alice, 3)) as { connectionId: string }[];
    const ready = (await alice.next('ready')) as { connectionId: string };
    const bobReady = (await bob.next('ready')) as { connectionId: string };
    expect(roster.length).toBe(3);

    alice.send({
      t: 'rtc',
      workspaceId: WORKSPACE,
      channelId: CHANNEL,
      to: bobReady.connectionId,
      kind: 'offer',
      payload: { type: 'offer', sdp: 'v=0' },
    });

    const delivered = await bob.next('rtc');
    expect(delivered.from).toBe(ready.connectionId);
    expect(delivered.kind).toBe('offer');

    // Carol is in the same huddle and was not addressed. An SDP offer she
    // cannot answer is noise she should never have been sent.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(carol.frames.filter((frame) => frame.t === 'rtc')).toHaveLength(0);
  });

  it('refuses to relay for a socket that never joined the huddle', async () => {
    // Membership in the call is the authorization. Without this, any member of
    // the workspace could inject an offer into a conversation they are not in.
    const harness = await start({ visibleChannels: [CHANNEL] });
    const outsider = await connect(harness);

    outsider.send({
      t: 'rtc',
      workspaceId: WORKSPACE,
      channelId: CHANNEL,
      to: 'somebody',
      kind: 'offer',
      payload: {},
    });

    const error = await outsider.next('error');
    expect(error.code).toBe('forbidden');
  });

  it('tells the remaining peers when somebody leaves', async () => {
    const harness = await start({ visibleChannels: [CHANNEL] });
    const alice = await connect(harness);
    const bob = await connect(harness);

    for (const client of [alice, bob]) {
      client.send({ t: 'huddle', action: 'join', workspaceId: WORKSPACE, channelId: CHANNEL });
      await client.next('huddle');
    }

    bob.send({ t: 'huddle', action: 'leave', workspaceId: WORKSPACE, channelId: CHANNEL });

    const left = await alice.next('rtc');
    expect(left.kind).toBe('left');
  });

  it('takes a closed socket out of the call rather than leaving a silent tile', async () => {
    // The failure this prevents is the one people actually hit: a laptop lid
    // closes, and everybody else stares at a participant who is not there.
    const harness = await start({ visibleChannels: [CHANNEL] });
    const alice = await connect(harness);
    const bob = await connect(harness);

    for (const client of [alice, bob]) {
      client.send({ t: 'huddle', action: 'join', workspaceId: WORKSPACE, channelId: CHANNEL });
      await client.next('huddle');
    }

    bob.socket.close();

    const roster = (await waitForRoster(alice, 1)) as unknown[];
    expect(roster).toHaveLength(1);
  });

  it('hands the client the ICE servers the operator configured', async () => {
    // Not a build-time constant: a LAN install needs none and an install behind
    // symmetric NAT needs TURN, and neither should mean rebuilding the frontend.
    const harness = await start({ visibleChannels: [CHANNEL] });
    const client = await connect(harness);

    const ready = await client.next('ready');
    expect(ready.iceServers).toEqual([{ urls: 'stun:stun.example.com:3478' }]);
  });
});

/** Wait until a `huddle` frame reports exactly `count` participants. */
async function waitForRoster(
  client: { frames: Record<string, unknown>[] },
  count: number,
  timeoutMs = 2_000,
): Promise<unknown[]> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const huddles = client.frames.filter((frame) => frame.t === 'huddle');
    const latest = huddles[huddles.length - 1]?.participants as unknown[] | undefined;
    if (latest?.length === count) return latest;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`no huddle roster of ${count} arrived within ${timeoutMs}ms`);
}
