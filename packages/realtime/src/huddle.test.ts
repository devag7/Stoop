import { describe, expect, it, vi } from 'vitest';

import {
  type HuddleSignal,
  type HuddleStoreOptions,
  MAX_HUDDLE_PARTICIPANTS,
  createHuddleStore,
  createSignalRelay,
} from './huddle.js';

const WORKSPACE = '00000000-0000-0000-0000-0000000000a1';
const CHANNEL = '00000000-0000-0000-0000-0000000000b2';

/**
 * The same shape of in-memory Valkey the presence tests use, plus sets.
 *
 * Real behaviour rather than recorded calls, because everything worth asserting
 * here is about what survives expiry — and a mock that only remembers being
 * called proves nothing about whether a closed laptop leaves the call.
 */
function fakeValkey() {
  const zsets = new Map<string, Map<string, number>>();
  const hashes = new Map<string, Map<string, string>>();
  const sets = new Map<string, Set<string>>();

  function zset(key: string): Map<string, number> {
    const existing = zsets.get(key);
    if (existing) return existing;
    const created = new Map<string, number>();
    zsets.set(key, created);
    return created;
  }
  function hash(key: string): Map<string, string> {
    const existing = hashes.get(key);
    if (existing) return existing;
    const created = new Map<string, string>();
    hashes.set(key, created);
    return created;
  }
  function set(key: string): Set<string> {
    const existing = sets.get(key);
    if (existing) return existing;
    const created = new Set<string>();
    sets.set(key, created);
    return created;
  }
  const bound = (value: number | string) =>
    value === '-inf'
      ? Number.NEGATIVE_INFINITY
      : value === '+inf'
        ? Number.POSITIVE_INFINITY
        : Number(value);

  const client: HuddleStoreOptions['client'] = {
    zadd: async (key, score, member) => zset(key).set(member, score),
    zrem: async (key, ...members) => {
      for (const member of members) zset(key).delete(member);
    },
    zrangebyscore: async (key, min, max) =>
      [...zset(key).entries()]
        .filter(([, score]) => score >= bound(min) && score <= bound(max))
        .sort((a, b) => a[1] - b[1])
        .map(([member]) => member),
    zremrangebyscore: async (key, min, max) => {
      for (const [member, score] of [...zset(key).entries()]) {
        if (score >= bound(min) && score <= bound(max)) zset(key).delete(member);
      }
    },
    hset: async (key, field, value) => hash(key).set(field, value),
    hdel: async (key, ...fields) => {
      for (const field of fields) hash(key).delete(field);
    },
    hmget: async (key, ...fields) => fields.map((field) => hash(key).get(field) ?? null),
    pexpire: async () => 1,
    smembers: async (key) => [...set(key)],
    sadd: async (key, ...members) => {
      for (const member of members) set(key).add(member);
    },
    srem: async (key, ...members) => {
      for (const member of members) set(key).delete(member);
    },
  };

  return { client, hashes, zsets };
}

function makeStore(now: () => number = () => 1_000) {
  const fake = fakeValkey();
  return { ...fake, store: createHuddleStore({ client: fake.client, ttlMs: 30_000, now }) };
}

describe('who is in a huddle', () => {
  it('lists the joiner back to themselves, so there is something to peer with', async () => {
    const { store } = makeStore();
    const result = await store.join(WORKSPACE, CHANNEL, { connectionId: 'a', userId: 'ann' });

    expect(result.ok).toBe(true);
    expect(result.ok && result.roster.map((p) => p.connectionId)).toEqual(['a']);
  });

  it('orders by arrival, so nobody’s tile moves when a third person joins', async () => {
    let clock = 1_000;
    const { store } = makeStore(() => clock);

    await store.join(WORKSPACE, CHANNEL, { connectionId: 'a', userId: 'ann' });
    clock += 5;
    await store.join(WORKSPACE, CHANNEL, { connectionId: 'b', userId: 'bo' });
    clock += 5;
    // Ann's heartbeat. It must not reorder her to the end.
    await store.join(WORKSPACE, CHANNEL, { connectionId: 'a', userId: 'ann' });

    const roster = await store.roster(WORKSPACE, CHANNEL);
    expect(roster.map((p) => p.connectionId)).toEqual(['a', 'b']);
  });

  it('drops a participant whose browser stopped sending heartbeats', async () => {
    // The only way a closed laptop leaves. There is no goodbye to trust.
    let clock = 1_000;
    const { store } = makeStore(() => clock);

    await store.join(WORKSPACE, CHANNEL, { connectionId: 'a', userId: 'ann' });
    await store.join(WORKSPACE, CHANNEL, { connectionId: 'b', userId: 'bo' });

    clock += 20_000;
    await store.join(WORKSPACE, CHANNEL, { connectionId: 'a', userId: 'ann' });

    clock += 20_000; // Bo is now 40s stale; Ann is 20s.
    const roster = await store.roster(WORKSPACE, CHANNEL);
    expect(roster.map((p) => p.userId)).toEqual(['ann']);
  });

  it('clears the detail of an expired participant, not only their index entry', async () => {
    // Otherwise a workspace accumulates the payload of every connection that
    // ever joined a call, with nothing pointing at it.
    let clock = 1_000;
    const { store, hashes } = makeStore(() => clock);

    await store.join(WORKSPACE, CHANNEL, { connectionId: 'a', userId: 'ann' });
    clock += 60_000;
    await store.roster(WORKSPACE, CHANNEL);

    const detail = hashes.get(`stp:huddle:${WORKSPACE}:${CHANNEL}:detail`);
    expect(detail?.size ?? 0).toBe(0);
  });
});

describe('the mesh ceiling', () => {
  it('refuses the person past the limit rather than degrading the call', async () => {
    const { store } = makeStore();
    for (let index = 0; index < MAX_HUDDLE_PARTICIPANTS; index += 1) {
      const result = await store.join(WORKSPACE, CHANNEL, {
        connectionId: `c${index}`,
        userId: `u${index}`,
      });
      expect(result.ok).toBe(true);
    }

    const overflow = await store.join(WORKSPACE, CHANNEL, {
      connectionId: 'one-too-many',
      userId: 'late',
    });
    expect(overflow).toEqual({ ok: false, reason: 'full' });
  });

  it('counts people, not tabs — a second tab is never the seventh person', async () => {
    const { store } = makeStore();
    for (let index = 0; index < MAX_HUDDLE_PARTICIPANTS; index += 1) {
      await store.join(WORKSPACE, CHANNEL, { connectionId: `c${index}`, userId: `u${index}` });
    }

    const secondTab = await store.join(WORKSPACE, CHANNEL, {
      connectionId: 'c0-other-tab',
      userId: 'u0',
    });
    expect(secondTab.ok).toBe(true);
  });

  it('lets a heartbeat through on a full huddle', async () => {
    // A rejoin that is refused for being over the limit drops somebody out of
    // a call they are already in, thirty seconds later.
    const { store } = makeStore();
    for (let index = 0; index < MAX_HUDDLE_PARTICIPANTS; index += 1) {
      await store.join(WORKSPACE, CHANNEL, { connectionId: `c${index}`, userId: `u${index}` });
    }

    const beat = await store.join(WORKSPACE, CHANNEL, { connectionId: 'c3', userId: 'u3' });
    expect(beat.ok).toBe(true);
  });
});

describe('what a participant says about themselves', () => {
  it('keeps mute state across a heartbeat', async () => {
    // The heartbeat carries the client's current state, but a heartbeat that
    // forgot it would unmute everyone every ten seconds.
    const { store } = makeStore();
    await store.join(WORKSPACE, CHANNEL, { connectionId: 'a', userId: 'ann' });
    await store.update(WORKSPACE, CHANNEL, 'a', { muted: true });
    await store.join(WORKSPACE, CHANNEL, { connectionId: 'a', userId: 'ann' });

    const roster = await store.roster(WORKSPACE, CHANNEL);
    expect(roster[0]?.muted).toBe(true);
  });

  it('will not invent a participant for a connection that never joined', async () => {
    const { store } = makeStore();
    const roster = await store.update(WORKSPACE, CHANNEL, 'never-joined', { muted: true });
    expect(roster).toEqual([]);
  });

  it('preserves the join time so an update does not reorder the roster', async () => {
    let clock = 1_000;
    const { store } = makeStore(() => clock);
    await store.join(WORKSPACE, CHANNEL, { connectionId: 'a', userId: 'ann' });
    clock += 5_000;
    await store.update(WORKSPACE, CHANNEL, 'a', { muted: true });

    const roster = await store.roster(WORKSPACE, CHANNEL);
    expect(roster[0]?.joinedAt).toBe(1_000);
  });
});

describe('finding the huddles in a workspace', () => {
  it('reports a channel with a live call', async () => {
    const { store } = makeStore();
    await store.join(WORKSPACE, CHANNEL, { connectionId: 'a', userId: 'ann' });
    expect(await store.active(WORKSPACE)).toEqual([{ channelId: CHANNEL, count: 1 }]);
  });

  it('does not report a channel whose call has emptied', async () => {
    // The channel set is a hint that outlives the call. A sidebar that shows a
    // huddle nobody is in is a sidebar people stop believing.
    const { store } = makeStore();
    await store.join(WORKSPACE, CHANNEL, { connectionId: 'a', userId: 'ann' });
    await store.leave(WORKSPACE, CHANNEL, 'a');

    expect(await store.active(WORKSPACE)).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */

function fakeRelayClients() {
  const listeners = new Set<(channel: string, message: string) => void>();
  const subscribed = new Set<string>();

  return {
    subscribed,
    publisher: {
      publish: async (channel: string, message: string) => {
        if (!subscribed.has(channel)) return 0;
        for (const listener of [...listeners]) listener(channel, message);
        return 1;
      },
    },
    subscriber: {
      subscribe: async (...channels: string[]) => {
        for (const channel of channels) subscribed.add(channel);
      },
      unsubscribe: async (...channels: string[]) => {
        for (const channel of channels) subscribed.delete(channel);
      },
      on: (_event: 'message', listener: (channel: string, message: string) => void) =>
        listeners.add(listener),
      off: (_event: 'message', listener: (channel: string, message: string) => void) =>
        listeners.delete(listener),
    },
  };
}

const OFFER: HuddleSignal = {
  workspaceId: WORKSPACE,
  channelId: CHANNEL,
  from: 'a',
  fromUserId: 'ann',
  to: 'b',
  kind: 'offer',
  payload: { type: 'offer', sdp: 'v=0' },
};

describe('the signalling relay', () => {
  it('carries a signal to a listener in another process', async () => {
    const clients = fakeRelayClients();
    const relay = createSignalRelay(clients);

    const heard: HuddleSignal[] = [];
    await relay.subscribe(WORKSPACE, (signal) => heard.push(signal));
    await relay.publish(OFFER);

    expect(heard).toEqual([OFFER]);
  });

  it('subscribes once however many listeners a workspace has', async () => {
    // One Valkey subscription per workspace, not per socket. The gateway holds
    // one of these per connection, and a busy workspace is hundreds.
    const clients = fakeRelayClients();
    const subscribe = vi.spyOn(clients.subscriber, 'subscribe');
    const relay = createSignalRelay(clients);

    await relay.subscribe(WORKSPACE, () => undefined);
    await relay.subscribe(WORKSPACE, () => undefined);

    expect(subscribe).toHaveBeenCalledTimes(1);
  });

  it('unsubscribes only when the last listener has gone', async () => {
    const clients = fakeRelayClients();
    const relay = createSignalRelay(clients);

    const first = await relay.subscribe(WORKSPACE, () => undefined);
    const second = await relay.subscribe(WORKSPACE, () => undefined);

    first();
    expect(clients.subscribed.size).toBe(1);
    second();
    expect(clients.subscribed.size).toBe(0);
  });

  it('drops a message with no sender rather than delivering it', async () => {
    // Anything that reaches Valkey can publish. A signal with no `from` names
    // no peer and cannot be answered, so it has nowhere to go.
    const clients = fakeRelayClients();
    const relay = createSignalRelay(clients);

    const heard: HuddleSignal[] = [];
    await relay.subscribe(WORKSPACE, (signal) => heard.push(signal));
    await clients.publisher.publish(
      `stprtc:1:${WORKSPACE}`,
      JSON.stringify({ channelId: CHANNEL }),
    );

    expect(heard).toEqual([]);
  });

  it('survives a listener that throws', async () => {
    const clients = fakeRelayClients();
    const errors: unknown[] = [];
    const relay = createSignalRelay({ ...clients, onError: (error) => errors.push(error) });

    const heard: HuddleSignal[] = [];
    await relay.subscribe(WORKSPACE, () => {
      throw new Error('boom');
    });
    await relay.subscribe(WORKSPACE, (signal) => heard.push(signal));
    await relay.publish(OFFER);

    expect(errors).toHaveLength(1);
    expect(heard).toEqual([OFFER]);
  });

  it('releases a listener only once, however many times it is called', async () => {
    const clients = fakeRelayClients();
    const relay = createSignalRelay(clients);

    const release = await relay.subscribe(WORKSPACE, () => undefined);
    const second = await relay.subscribe(WORKSPACE, () => undefined);
    release();
    release();

    // The double release must not have taken the other listener's subscription
    // with it.
    expect(clients.subscribed.size).toBe(1);
    second();
  });
});
