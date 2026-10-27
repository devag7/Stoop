import { describe, expect, it } from 'vitest';

import { type PresenceClient, createPresenceStore } from './presence.js';

const WORKSPACE = '00000000-0000-0000-0000-000000000ff1';

/**
 * An in-memory stand-in for the handful of Valkey commands presence uses.
 *
 * Small enough to be obviously correct, which matters: the expiry behaviour
 * below is the whole point of the design, and testing it against a mock that
 * only records calls would prove nothing about whether a dead tab disappears.
 */
function fakeValkey() {
  const zsets = new Map<string, Map<string, number>>();
  const hashes = new Map<string, Map<string, string>>();
  const expiries = new Map<string, number>();

  const zset = (key: string) => {
    const existing = zsets.get(key);
    if (existing) return existing;
    const created = new Map<string, number>();
    zsets.set(key, created);
    return created;
  };
  const hash = (key: string) => {
    const existing = hashes.get(key);
    if (existing) return existing;
    const created = new Map<string, string>();
    hashes.set(key, created);
    return created;
  };
  const bound = (value: number | string, fallback: number) =>
    value === '-inf' ? Number.NEGATIVE_INFINITY : value === '+inf' ? fallback : Number(value);

  const client: PresenceClient = {
    zadd: async (key, score, member) => zset(key).set(member, score),
    zrem: async (key, ...members) => {
      for (const member of members) zset(key).delete(member);
    },
    zrangebyscore: async (key, min, max) => {
      const low = bound(min, Number.NEGATIVE_INFINITY);
      const high = bound(max, Number.POSITIVE_INFINITY);
      return [...zset(key).entries()]
        .filter(([, score]) => score >= low && score <= high)
        .sort((a, b) => a[1] - b[1])
        .map(([member]) => member);
    },
    zremrangebyscore: async (key, min, max) => {
      const low = bound(min, Number.NEGATIVE_INFINITY);
      const high = bound(max, Number.POSITIVE_INFINITY);
      for (const [member, score] of [...zset(key).entries()]) {
        if (score >= low && score <= high) zset(key).delete(member);
      }
    },
    hset: async (key, field, value) => hash(key).set(field, value),
    hdel: async (key, ...fields) => {
      for (const field of fields) hash(key).delete(field);
    },
    hmget: async (key, ...fields) => fields.map((field) => hash(key).get(field) ?? null),
    pexpire: async (key, ms) => expiries.set(key, ms),
  };

  return { client, zsets, hashes, expiries };
}

function store(now: () => number, ttlMs = 30_000) {
  const valkey = fakeValkey();
  return { ...valkey, store: createPresenceStore({ client: valkey.client, ttlMs, now }) };
}

describe('presence', () => {
  it('reports someone who has just checked in', async () => {
    const { store: presence } = store(() => 1_000);
    await presence.heartbeat(WORKSPACE, { connectionId: 'c1', userId: 'u1' });

    await expect(presence.list(WORKSPACE)).resolves.toEqual([
      { userId: 'u1', connections: 1, locations: [], seenAt: 1_000 },
    ]);
  });

  it('keeps one person present while any of their tabs is', async () => {
    // Keying on the user rather than the connection would mark someone away for
    // closing one of two tabs they still have open.
    let clock = 1_000;
    const { store: presence } = store(() => clock);

    await presence.heartbeat(WORKSPACE, {
      connectionId: 'c1',
      userId: 'u1',
      location: { surface: 'project', id: 'p1' },
    });
    await presence.heartbeat(WORKSPACE, {
      connectionId: 'c2',
      userId: 'u1',
      location: { surface: 'document', id: 'd1' },
    });

    const [person] = await presence.list(WORKSPACE);
    expect(person).toMatchObject({ userId: 'u1', connections: 2 });
    expect(person?.locations).toEqual([
      { surface: 'project', id: 'p1' },
      { surface: 'document', id: 'd1' },
    ]);

    clock = 2_000;
    await presence.leave(WORKSPACE, 'c1');
    await expect(presence.list(WORKSPACE)).resolves.toMatchObject([
      { userId: 'u1', connections: 1 },
    ]);
  });

  it('forgets a connection that stopped sending heartbeats', async () => {
    // The crashed-browser case. Nothing sends a goodbye, and nothing runs on a
    // schedule to clean up — the entry simply ages out of the range query.
    let clock = 1_000;
    const { store: presence } = store(() => clock, 30_000);

    await presence.heartbeat(WORKSPACE, { connectionId: 'gone', userId: 'u1' });
    await presence.heartbeat(WORKSPACE, { connectionId: 'here', userId: 'u2' });

    clock = 20_000;
    await presence.heartbeat(WORKSPACE, { connectionId: 'here', userId: 'u2' });

    clock = 40_000;
    await expect(presence.list(WORKSPACE)).resolves.toMatchObject([{ userId: 'u2' }]);
  });

  it('deletes what it expired rather than filtering it every time', async () => {
    // Otherwise a busy workspace accumulates every connection it has ever had,
    // and the read gets slower forever.
    let clock = 1_000;
    const { store: presence, zsets, hashes } = store(() => clock, 10_000);

    await presence.heartbeat(WORKSPACE, { connectionId: 'c1', userId: 'u1' });
    clock = 50_000;
    await presence.list(WORKSPACE);

    expect(zsets.get(`stp:presence:${WORKSPACE}`)?.size).toBe(0);
    expect(hashes.get(`stp:presence:${WORKSPACE}:detail`)?.size).toBe(0);
  });

  it('drops an entry indexed but never written', async () => {
    // The two writes are not atomic, so a process dying between them leaves
    // this behind. Reporting a present user we know nothing about would put a
    // nameless avatar on the board.
    const { store: presence, client, zsets } = store(() => 1_000);
    await client.zadd(`stp:presence:${WORKSPACE}`, 1_000, 'orphan');

    await expect(presence.list(WORKSPACE)).resolves.toEqual([]);
    expect(zsets.get(`stp:presence:${WORKSPACE}`)?.has('orphan')).toBe(false);
  });

  it('drops an entry whose detail will not parse', async () => {
    const { store: presence, client } = store(() => 1_000);
    await client.zadd(`stp:presence:${WORKSPACE}`, 1_000, 'c1');
    await client.hset(`stp:presence:${WORKSPACE}:detail`, 'c1', 'not json');

    await expect(presence.list(WORKSPACE)).resolves.toEqual([]);
  });

  it('gives the keys a lifetime so an emptied workspace does not linger', async () => {
    // Without this, every workspace that ever had a visitor keeps a pair of
    // empty structures in Valkey for good.
    const { store: presence, expiries } = store(() => 1_000, 30_000);
    await presence.heartbeat(WORKSPACE, { connectionId: 'c1', userId: 'u1' });

    expect(expiries.get(`stp:presence:${WORKSPACE}`)).toBe(300_000);
    expect(expiries.get(`stp:presence:${WORKSPACE}:detail`)).toBe(300_000);
  });

  it('keeps workspaces apart', async () => {
    const { store: presence } = store(() => 1_000);
    await presence.heartbeat(WORKSPACE, { connectionId: 'c1', userId: 'u1' });
    await presence.heartbeat('other-workspace', { connectionId: 'c2', userId: 'u2' });

    await expect(presence.list(WORKSPACE)).resolves.toMatchObject([{ userId: 'u1' }]);
    await expect(presence.list('other-workspace')).resolves.toMatchObject([{ userId: 'u2' }]);
  });

  it('orders the most recently seen first', async () => {
    let clock = 1_000;
    const { store: presence } = store(() => clock);

    await presence.heartbeat(WORKSPACE, { connectionId: 'c1', userId: 'early' });
    clock = 2_000;
    await presence.heartbeat(WORKSPACE, { connectionId: 'c2', userId: 'late' });

    await expect(presence.list(WORKSPACE)).resolves.toMatchObject([
      { userId: 'late' },
      { userId: 'early' },
    ]);
  });
});
