/**
 * Valkey, in this process.
 *
 * A self-hosted install runs one app process, and for one process the shared
 * state Valkey holds (presence, huddle rosters, the event fan-out, huddle
 * signalling) can live in memory instead. This implements exactly the commands
 * those stores use, with the same semantics, so `createPresenceStore`,
 * `createHuddleStore`, `createValkeyBus` and `createSignalRelay` run unchanged
 * on top of it: one code path, two backends.
 *
 * What it is not: shared. Two app processes each holding one of these see
 * different rosters and never hear each other's events, so it is only correct
 * for a single replica. Anything that runs more than one (Helm with
 * `replicaCount > 1`) must set `VALKEY_URL`.
 *
 * Expiry is honoured, unlike a test fake: presence and huddles rely on keys
 * vanishing when nobody refreshes them, and a long-running process that kept
 * every dead key would grow without bound. Expired keys are dropped when they
 * are next touched and in an occasional sweep.
 *
 * Published messages are delivered on a later tick, as Valkey delivers them
 * over a socket: a listener never runs inside `publish`, so a publisher holding
 * a lock or mid-loop cannot be re-entered by its own message.
 */

type MessageListener = (channel: string, message: string) => void;

export interface InProcessCommands {
  zadd(key: string, score: number, member: string): Promise<number>;
  zrem(key: string, ...members: string[]): Promise<number>;
  zrangebyscore(key: string, min: number | string, max: number | string): Promise<string[]>;
  zremrangebyscore(key: string, min: number | string, max: number | string): Promise<number>;
  hset(key: string, field: string, value: string): Promise<number>;
  hdel(key: string, ...fields: string[]): Promise<number>;
  hmget(key: string, ...fields: string[]): Promise<(string | null)[]>;
  pexpire(key: string, milliseconds: number): Promise<number>;
  smembers(key: string): Promise<string[]>;
  sadd(key: string, ...members: string[]): Promise<number>;
  srem(key: string, ...members: string[]): Promise<number>;
}

export interface InProcessPublisher {
  publish(channel: string, message: string): Promise<number>;
}

export interface InProcessSubscriber {
  subscribe(...channels: string[]): Promise<number>;
  unsubscribe(...channels: string[]): Promise<number>;
  on(event: 'message', listener: MessageListener): InProcessSubscriber;
  off(event: 'message', listener: MessageListener): InProcessSubscriber;
}

export interface InProcessValkey {
  commands: InProcessCommands;
  publisher: InProcessPublisher;
  subscriber: InProcessSubscriber;
  /** Number of live keys. Diagnostics and tests. */
  size(): number;
  close(): Promise<void>;
}

/** Writes between expiry sweeps. Small enough to bound memory, rare enough to cost nothing. */
const SWEEP_EVERY = 500;

export function createInProcessValkey(options: { now?: () => number } = {}): InProcessValkey {
  const now = options.now ?? Date.now;

  const zsets = new Map<string, Map<string, number>>();
  const hashes = new Map<string, Map<string, string>>();
  const sets = new Map<string, Set<string>>();
  const expiries = new Map<string, number>();

  let writes = 0;
  let closed = false;

  const drop = (key: string) => {
    zsets.delete(key);
    hashes.delete(key);
    sets.delete(key);
    expiries.delete(key);
  };

  /** Drops the key if its time is up. Called on every access, as Valkey does. */
  const alive = (key: string) => {
    const at = expiries.get(key);
    if (at !== undefined && at <= now()) drop(key);
  };

  const sweep = () => {
    writes += 1;
    if (writes % SWEEP_EVERY !== 0) return;
    const t = now();
    for (const [key, at] of expiries) if (at <= t) drop(key);
  };

  function bucket<T>(store: Map<string, T>, key: string, make: () => T): T {
    alive(key);
    const existing = store.get(key);
    if (existing) return existing;
    const created = make();
    store.set(key, created);
    return created;
  }

  /** A collection that became empty no longer exists, and neither does its expiry. */
  const prune = (key: string, size: number) => {
    if (size === 0) drop(key);
  };

  const bound = (value: number | string) =>
    value === '-inf'
      ? Number.NEGATIVE_INFINITY
      : value === '+inf'
        ? Number.POSITIVE_INFINITY
        : Number(value);

  const commands: InProcessCommands = {
    async zadd(key, score, member) {
      sweep();
      const zset = bucket(zsets, key, () => new Map<string, number>());
      const added = zset.has(member) ? 0 : 1;
      zset.set(member, score);
      return added;
    },
    async zrem(key, ...members) {
      alive(key);
      const zset = zsets.get(key);
      if (!zset) return 0;
      let removed = 0;
      for (const member of members) if (zset.delete(member)) removed += 1;
      prune(key, zset.size);
      return removed;
    },
    async zrangebyscore(key, min, max) {
      alive(key);
      const zset = zsets.get(key);
      if (!zset) return [];
      const lo = bound(min);
      const hi = bound(max);
      return [...zset.entries()]
        .filter(([, score]) => score >= lo && score <= hi)
        .sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1))
        .map(([member]) => member);
    },
    async zremrangebyscore(key, min, max) {
      alive(key);
      const zset = zsets.get(key);
      if (!zset) return 0;
      const lo = bound(min);
      const hi = bound(max);
      let removed = 0;
      for (const [member, score] of [...zset.entries()]) {
        if (score >= lo && score <= hi) {
          zset.delete(member);
          removed += 1;
        }
      }
      prune(key, zset.size);
      return removed;
    },
    async hset(key, field, value) {
      sweep();
      const hash = bucket(hashes, key, () => new Map<string, string>());
      const added = hash.has(field) ? 0 : 1;
      hash.set(field, value);
      return added;
    },
    async hdel(key, ...fields) {
      alive(key);
      const hash = hashes.get(key);
      if (!hash) return 0;
      let removed = 0;
      for (const field of fields) if (hash.delete(field)) removed += 1;
      prune(key, hash.size);
      return removed;
    },
    async hmget(key, ...fields) {
      alive(key);
      const hash = hashes.get(key);
      return fields.map((field) => hash?.get(field) ?? null);
    },
    async pexpire(key, milliseconds) {
      alive(key);
      if (!zsets.has(key) && !hashes.has(key) && !sets.has(key)) return 0;
      expiries.set(key, now() + milliseconds);
      return 1;
    },
    async smembers(key) {
      alive(key);
      return [...(sets.get(key) ?? [])];
    },
    async sadd(key, ...members) {
      sweep();
      const set = bucket(sets, key, () => new Set<string>());
      let added = 0;
      for (const member of members) {
        if (!set.has(member)) {
          set.add(member);
          added += 1;
        }
      }
      return added;
    },
    async srem(key, ...members) {
      alive(key);
      const set = sets.get(key);
      if (!set) return 0;
      let removed = 0;
      for (const member of members) if (set.delete(member)) removed += 1;
      prune(key, set.size);
      return removed;
    },
  };

  // One subscriber "connection", shared by the bus and the huddle relay exactly
  // as they share one Valkey subscriber: a set of channels, and every listener
  // hears every message on any of them.
  const channels = new Set<string>();
  const listeners = new Set<MessageListener>();

  const subscriber: InProcessSubscriber = {
    async subscribe(...names) {
      for (const name of names) channels.add(name);
      return channels.size;
    },
    async unsubscribe(...names) {
      for (const name of names) channels.delete(name);
      return channels.size;
    },
    on(_event, listener) {
      listeners.add(listener);
      return subscriber;
    },
    off(_event, listener) {
      listeners.delete(listener);
      return subscriber;
    },
  };

  const publisher: InProcessPublisher = {
    async publish(channel, message) {
      if (closed || !channels.has(channel)) return 0;
      const receivers = [...listeners];
      setImmediate(() => {
        // Re-checked at delivery: an unsubscribe between publish and delivery
        // means nobody is listening any more, as with a real connection.
        if (closed || !channels.has(channel)) return;
        for (const listener of receivers) listener(channel, message);
      });
      return 1;
    },
  };

  return {
    commands,
    publisher,
    subscriber,
    size: () => {
      const t = now();
      for (const [key, at] of expiries) if (at <= t) drop(key);
      return zsets.size + hashes.size + sets.size;
    },
    async close() {
      closed = true;
      channels.clear();
      listeners.clear();
    },
  };
}
