/**
 * The handful of Redis commands presence and huddles use, held in memory.
 *
 * In self-host, presence and huddle rosters live in Valkey because several app
 * processes have to agree on them. In hosted mode every socket for a workspace
 * is held by one Durable Object, so the shared store can be the object's own
 * memory — and the presence and huddle logic in `@sprintwire/realtime` runs
 * unchanged on top of it, rather than being written a second time.
 *
 * Losing this memory is acceptable by design: presence is rebuilt by the next
 * 10-second heartbeat, and a huddle roster by the participants' `join`
 * heartbeats, exactly as when a Valkey key expires.
 */

import type { PresenceClient } from '@sprintwire/realtime';

export interface MemoryKv extends PresenceClient {
  smembers(key: string): Promise<string[]>;
  sadd(key: string, ...members: string[]): Promise<unknown>;
  srem(key: string, ...members: string[]): Promise<unknown>;
}

function bound(value: number | string): number {
  if (value === '-inf') return Number.NEGATIVE_INFINITY;
  if (value === '+inf') return Number.POSITIVE_INFINITY;
  return Number(value);
}

export function createMemoryKv(now: () => number = () => Date.now()): MemoryKv {
  const sortedSets = new Map<string, Map<string, number>>();
  const hashes = new Map<string, Map<string, string>>();
  const sets = new Map<string, Set<string>>();
  const expiries = new Map<string, number>();

  function expire(key: string): void {
    const at = expiries.get(key);
    if (at !== undefined && at <= now()) {
      sortedSets.delete(key);
      hashes.delete(key);
      sets.delete(key);
      expiries.delete(key);
    }
  }

  function zset(key: string): Map<string, number> {
    expire(key);
    let value = sortedSets.get(key);
    if (!value) {
      value = new Map();
      sortedSets.set(key, value);
    }
    return value;
  }

  function hash(key: string): Map<string, string> {
    expire(key);
    let value = hashes.get(key);
    if (!value) {
      value = new Map();
      hashes.set(key, value);
    }
    return value;
  }

  function set(key: string): Set<string> {
    expire(key);
    let value = sets.get(key);
    if (!value) {
      value = new Set();
      sets.set(key, value);
    }
    return value;
  }

  function inRange(key: string, min: number | string, max: number | string): string[] {
    const low = bound(min);
    const high = bound(max);
    return [...zset(key).entries()]
      .filter(([, score]) => score >= low && score <= high)
      .sort((a, b) => a[1] - b[1])
      .map(([member]) => member);
  }

  return {
    async zadd(key, score, member) {
      zset(key).set(member, score);
      return 1;
    },
    async zrem(key, ...members) {
      const value = zset(key);
      for (const member of members) value.delete(member);
      return members.length;
    },
    async zrangebyscore(key, min, max) {
      return inRange(key, min, max);
    },
    async zremrangebyscore(key, min, max) {
      const value = zset(key);
      const doomed = inRange(key, min, max);
      for (const member of doomed) value.delete(member);
      return doomed.length;
    },
    async hset(key, field, value) {
      hash(key).set(field, value);
      return 1;
    },
    async hdel(key, ...fields) {
      const value = hash(key);
      for (const field of fields) value.delete(field);
      return fields.length;
    },
    async hmget(key, ...fields) {
      const value = hash(key);
      return fields.map((field) => value.get(field) ?? null);
    },
    async pexpire(key, milliseconds) {
      expiries.set(key, now() + milliseconds);
      return 1;
    },
    async smembers(key) {
      return [...set(key)];
    },
    async sadd(key, ...members) {
      const value = set(key);
      for (const member of members) value.add(member);
      return members.length;
    },
    async srem(key, ...members) {
      const value = set(key);
      for (const member of members) value.delete(member);
      return members.length;
    },
  };
}
