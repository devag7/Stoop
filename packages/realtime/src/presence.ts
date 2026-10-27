/**
 * Who is here, and where they are looking.
 *
 * Presence never reaches Postgres. A cursor moving at thirty frames a second is
 * not a fact worth durably storing, and writing it would put the most
 * write-heavy traffic in the product through the same tables the work lives in.
 * It lives in Valkey with a TTL, and if the whole thing were lost the worst
 * outcome is that some avatars disappear for a few seconds.
 *
 * That is also what keeps row-level security out of the question here: there are
 * no rows. The only tenancy control presence needs is that a key names its
 * workspace, which every key below does.
 *
 * ## Identity is the connection, not the person
 *
 * One person with the board open in two tabs is two connections. Keying on the
 * user would mean closing either tab marks them away while they are still
 * looking at the other one. Entries are therefore per connection and collapsed
 * into people on read.
 *
 * ## Expiry is a sweep, not a timer
 *
 * A browser that crashes sends no goodbye. Rather than trusting a disconnect we
 * may never receive, each entry carries the time of its last heartbeat and
 * anything older than `ttlMs` is simply not returned — and is deleted in
 * passing. Nothing has to run on a schedule for a dead tab to vanish, which
 * matters because "the cleanup job stopped" would otherwise show as a room full
 * of ghosts.
 */

import type { Topic } from './events.js';

/** Commands this needs. An `ioredis` connection satisfies it structurally. */
export interface PresenceClient {
  zadd(key: string, score: number, member: string): Promise<unknown>;
  zrem(key: string, ...members: string[]): Promise<unknown>;
  zrangebyscore(key: string, min: number | string, max: number | string): Promise<string[]>;
  zremrangebyscore(key: string, min: number | string, max: number | string): Promise<unknown>;
  hset(key: string, field: string, value: string): Promise<unknown>;
  hdel(key: string, ...fields: string[]): Promise<unknown>;
  hmget(key: string, ...fields: string[]): Promise<(string | null)[]>;
  pexpire(key: string, milliseconds: number): Promise<unknown>;
}

/** Where someone is looking. Free-form so a new surface needs no change here. */
export interface PresenceLocation {
  /** `channel`, `document`, `inbox`, … */
  surface: string;
  /** The id of that surface, when it has one. */
  id?: string;
}

export interface PresenceEntry {
  connectionId: string;
  userId: string;
  location?: PresenceLocation;
  /** Epoch milliseconds of the last heartbeat. */
  seenAt: number;
}

/** One person, however many connections they hold. */
export interface PresentUser {
  userId: string;
  connections: number;
  /** Every distinct place this person is looking. */
  locations: PresenceLocation[];
  /** The most recent heartbeat across their connections. */
  seenAt: number;
}

export interface PresenceStoreOptions {
  client: PresenceClient;
  /**
   * How long after its last heartbeat an entry still counts as present.
   *
   * Wants to be comfortably more than the client's heartbeat interval — at
   * least twice — or one dropped frame on a slow connection makes someone
   * flicker out and back in. Thirty seconds against a ten-second heartbeat
   * tolerates two missed beats.
   */
  ttlMs?: number;
  /** Injectable so tests can control expiry without waiting for it. */
  now?: () => number;
}

const DEFAULT_TTL_MS = 30_000;

export interface PresenceStore {
  /** Record or refresh a connection. Called on join and on every heartbeat. */
  heartbeat(workspaceId: string, entry: Omit<PresenceEntry, 'seenAt'>): Promise<void>;
  /** Remove one connection. Called on a clean disconnect. */
  leave(workspaceId: string, connectionId: string): Promise<void>;
  /** Everyone currently present, collapsed by user. Sweeps the stale in passing. */
  list(workspaceId: string): Promise<PresentUser[]>;
  /** The raw per-connection entries, for a gateway that needs cursors. */
  entries(workspaceId: string): Promise<PresenceEntry[]>;
}

export function createPresenceStore(options: PresenceStoreOptions): PresenceStore {
  const { client } = options;
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const now = options.now ?? (() => Date.now());

  /**
   * Two keys per workspace: a sorted set scored by heartbeat time, and a hash
   * holding each connection's detail.
   *
   * The split is what makes expiry cheap. Answering "who is here" is one range
   * query on the index rather than reading and filtering every payload, and the
   * sweep is a single `ZREMRANGEBYSCORE` instead of a scan.
   */
  const indexKey = (workspaceId: string) => `stp:presence:${workspaceId}`;
  const detailKey = (workspaceId: string) => `stp:presence:${workspaceId}:detail`;

  async function readFresh(workspaceId: string): Promise<PresenceEntry[]> {
    const at = now();
    const cutoff = at - ttlMs;

    // Read what has expired *before* removing it. `ZREMRANGEBYSCORE` alone
    // takes the entry out of the index, which is enough to stop reporting the
    // connection — and leaves its payload in the hash with nothing pointing at
    // it, forever. A workspace would then carry the detail of every connection
    // it had ever seen. The index has to name them so the hash can be cleared
    // too.
    const expired = await client.zrangebyscore(indexKey(workspaceId), '-inf', cutoff);
    if (expired.length > 0) {
      await client.zremrangebyscore(indexKey(workspaceId), '-inf', cutoff);
      await client.hdel(detailKey(workspaceId), ...expired);
    }

    const connectionIds = await client.zrangebyscore(indexKey(workspaceId), cutoff, '+inf');
    if (connectionIds.length === 0) return [];

    const raw = await client.hmget(detailKey(workspaceId), ...connectionIds);

    const entries: PresenceEntry[] = [];
    const orphans: string[] = [];

    for (const [index, connectionId] of connectionIds.entries()) {
      const value = raw[index];
      if (!value) {
        // In the index but not the hash: the two writes are not atomic, so a
        // process dying between them leaves this behind. Drop it rather than
        // reporting a present user we know nothing about.
        orphans.push(connectionId);
        continue;
      }
      const parsed = parseEntry(connectionId, value);
      if (parsed) entries.push(parsed);
      else orphans.push(connectionId);
    }

    if (orphans.length > 0) {
      await client.zrem(indexKey(workspaceId), ...orphans);
      await client.hdel(detailKey(workspaceId), ...orphans);
    }

    return entries;
  }

  return {
    async heartbeat(workspaceId, entry) {
      const at = now();
      const detail = JSON.stringify({
        userId: entry.userId,
        ...(entry.location ? { location: entry.location } : {}),
        seenAt: at,
      });

      await client.zadd(indexKey(workspaceId), at, entry.connectionId);
      await client.hset(detailKey(workspaceId), entry.connectionId, detail);

      // A whole workspace can go quiet — everyone leaves, or the process holding
      // them dies. Without this the two keys survive forever as empty
      // structures, one pair per workspace that ever had a visitor. Pushed out
      // on every heartbeat, so an occupied workspace never expires.
      const keyTtl = ttlMs * 10;
      await client.pexpire(indexKey(workspaceId), keyTtl);
      await client.pexpire(detailKey(workspaceId), keyTtl);
    },

    async leave(workspaceId, connectionId) {
      await client.zrem(indexKey(workspaceId), connectionId);
      await client.hdel(detailKey(workspaceId), connectionId);
    },

    entries: readFresh,

    async list(workspaceId) {
      const entries = await readFresh(workspaceId);
      const byUser = new Map<string, PresentUser>();

      for (const entry of entries) {
        const existing = byUser.get(entry.userId);
        if (!existing) {
          byUser.set(entry.userId, {
            userId: entry.userId,
            connections: 1,
            locations: entry.location ? [entry.location] : [],
            seenAt: entry.seenAt,
          });
          continue;
        }

        existing.connections += 1;
        existing.seenAt = Math.max(existing.seenAt, entry.seenAt);
        if (entry.location && !existing.locations.some((l) => sameLocation(l, entry.location))) {
          existing.locations.push(entry.location);
        }
      }

      return [...byUser.values()].sort((a, b) => b.seenAt - a.seenAt);
    },
  };
}

function sameLocation(a: PresenceLocation, b: PresenceLocation | undefined): boolean {
  return Boolean(b) && a.surface === b?.surface && a.id === b?.id;
}

function parseEntry(connectionId: string, raw: string): PresenceEntry | null {
  try {
    const value = JSON.parse(raw) as Partial<PresenceEntry>;
    if (typeof value.userId !== 'string' || typeof value.seenAt !== 'number') return null;
    return {
      connectionId,
      userId: value.userId,
      ...(value.location ? { location: value.location } : {}),
      seenAt: value.seenAt,
    };
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/*  Ephemeral traffic                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Cursors and typing indicators are published and never stored.
 *
 * They are only interesting for as long as they take to arrive: a cursor
 * position from two seconds ago is worse than no cursor at all, because it draws
 * someone's pointer where they are not. So there is no store for them — they go
 * onto a topic and reach whoever is listening at that instant.
 *
 * The type lives here rather than in `events.ts` because it is presence, not a
 * change to anything. Nothing durable moved; nothing needs a sequence number.
 */
export interface EphemeralSignal {
  kind: 'cursor' | 'typing' | 'selection';
  connectionId: string;
  userId: string;
  topic: Topic;
  /** Interpreted by the surface that drew it. A cursor's is `{x, y}`. */
  detail?: Record<string, unknown>;
}
