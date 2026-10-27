/**
 * Huddles: the roster, and the signalling that makes one possible.
 *
 * A huddle is a live audio call attached to a channel. Two things are needed
 * for one to exist and neither of them is a table:
 *
 *  - **Who is in it right now.** Ephemeral by nature — a huddle that outlives
 *    the browsers in it is a ghost room somebody has to be told to leave. It
 *    lives in Valkey with a TTL, swept on read, exactly like presence.
 *  - **A way for two browsers to find each other.** WebRTC needs an offer, an
 *    answer and a trickle of ICE candidates to cross between the two peers
 *    before any audio flows. None of that is worth storing for even a second:
 *    an SDP offer is meaningless to anyone who is not the peer it was made for,
 *    and stale the moment the connection is up.
 *
 * ## The media never touches the server
 *
 * Peers connect to each other directly, in a mesh — every participant holds one
 * `RTCPeerConnection` per other participant. That is what lets a self-hosted
 * install do audio at all without operating an SFU, and it is also the ceiling
 * on it: n participants means n-1 uplinks each, so the practical limit is a
 * handful of people, enforced by {@link MAX_HUDDLE_PARTICIPANTS}. Beyond that
 * the honest answer is an SFU, not a bigger mesh.
 *
 * The server's whole job is introductions. It never sees, decodes, records or
 * relays a single audio frame.
 *
 * ## Why signalling is its own relay and not the event bus
 *
 * Every event on the bus carries `seq`, the workspace's monotonic write
 * counter, and clients use it to drop their own echoes and to detect a stale
 * read. Signalling has no write behind it and therefore no honest `seq` to
 * put there — a zero would read as "older than everything you have applied" and
 * be dropped by exactly the mechanism that makes the bus trustworthy.
 *
 * So this is a second, deliberately dumber fan-out on its own key prefix: no
 * ordering, no de-duplication, no delivery guarantee. If a candidate is lost
 * the connection is retried; if the relay is down entirely, huddles do not
 * start and nothing else notices.
 */

import type { PresenceClient } from './presence.js';

/**
 * The mesh's ceiling.
 *
 * Six people is fifteen peer connections and five uplink streams each, which a
 * laptop on a decent connection carries. Ten is forty-five and it does not.
 * Refusing the seventh with a clear message is better than admitting them to a
 * call that degrades for everybody already in it.
 */
export const MAX_HUDDLE_PARTICIPANTS = 6;

/** How long after its last heartbeat a participant is still in the huddle. */
const DEFAULT_TTL_MS = 30_000;

export interface HuddleParticipant {
  connectionId: string;
  userId: string;
  /** Self-reported. The server has no way to verify it and does not pretend to. */
  muted: boolean;
  /** Whether this participant is sending a screen track. */
  sharing: boolean;
  /** Epoch milliseconds this connection joined. Orders the roster stably. */
  joinedAt: number;
  seenAt: number;
}

export interface HuddleStore {
  /** Join, or refresh an existing membership. Returns the roster afterwards. */
  join(
    workspaceId: string,
    channelId: string,
    participant: Pick<HuddleParticipant, 'connectionId' | 'userId'> &
      Partial<Pick<HuddleParticipant, 'muted' | 'sharing'>>,
  ): Promise<{ ok: true; roster: HuddleParticipant[] } | { ok: false; reason: 'full' }>;
  /** Change what this connection reports about itself. */
  update(
    workspaceId: string,
    channelId: string,
    connectionId: string,
    patch: Partial<Pick<HuddleParticipant, 'muted' | 'sharing'>>,
  ): Promise<HuddleParticipant[]>;
  leave(workspaceId: string, channelId: string, connectionId: string): Promise<HuddleParticipant[]>;
  roster(workspaceId: string, channelId: string): Promise<HuddleParticipant[]>;
  /** Every channel in the workspace with a live huddle, and how many are in it. */
  active(workspaceId: string): Promise<Array<{ channelId: string; count: number }>>;
}

export interface HuddleStoreOptions {
  client: PresenceClient & {
    smembers(key: string): Promise<string[]>;
    sadd(key: string, ...members: string[]): Promise<unknown>;
    srem(key: string, ...members: string[]): Promise<unknown>;
  };
  ttlMs?: number;
  now?: () => number;
}

export function createHuddleStore(options: HuddleStoreOptions): HuddleStore {
  const { client } = options;
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const now = options.now ?? (() => Date.now());

  // Same two-key shape as presence — a sorted set scored by heartbeat so expiry
  // is one range delete, and a hash holding each participant's detail.
  const indexKey = (w: string, c: string) => `stp:huddle:${w}:${c}`;
  const detailKey = (w: string, c: string) => `stp:huddle:${w}:${c}:detail`;
  /**
   * Which channels in this workspace have a huddle.
   *
   * Without it, "is there a huddle in any of my channels" is a key scan on
   * every sidebar render. The set can hold a channel whose huddle has since
   * emptied, so a read always confirms against the roster and prunes what it
   * finds — the set is a hint, never the answer.
   */
  const activeKey = (w: string) => `stp:huddle:${w}:channels`;

  async function readFresh(w: string, c: string): Promise<HuddleParticipant[]> {
    const cutoff = now() - ttlMs;

    const expired = await client.zrangebyscore(indexKey(w, c), '-inf', cutoff);
    if (expired.length > 0) {
      await client.zremrangebyscore(indexKey(w, c), '-inf', cutoff);
      await client.hdel(detailKey(w, c), ...expired);
    }

    const ids = await client.zrangebyscore(indexKey(w, c), cutoff, '+inf');
    if (ids.length === 0) {
      await client.srem(activeKey(w), c);
      return [];
    }

    const raw = await client.hmget(detailKey(w, c), ...ids);
    const roster: HuddleParticipant[] = [];
    const orphans: string[] = [];

    for (const [index, connectionId] of ids.entries()) {
      const value = raw[index];
      const parsed = value ? parse(connectionId, value) : null;
      if (parsed) roster.push(parsed);
      else orphans.push(connectionId);
    }

    if (orphans.length > 0) {
      await client.zrem(indexKey(w, c), ...orphans);
      await client.hdel(detailKey(w, c), ...orphans);
    }

    // Stable by arrival, so nobody's tile jumps when a third person joins.
    return roster.sort((a, b) => a.joinedAt - b.joinedAt);
  }

  async function write(w: string, c: string, participant: HuddleParticipant): Promise<void> {
    const detail = JSON.stringify({
      userId: participant.userId,
      muted: participant.muted,
      sharing: participant.sharing,
      joinedAt: participant.joinedAt,
      seenAt: participant.seenAt,
    });

    await client.zadd(indexKey(w, c), participant.seenAt, participant.connectionId);
    await client.hset(detailKey(w, c), participant.connectionId, detail);
    await client.sadd(activeKey(w), c);

    const keyTtl = ttlMs * 10;
    await client.pexpire(indexKey(w, c), keyTtl);
    await client.pexpire(detailKey(w, c), keyTtl);
    await client.pexpire(activeKey(w), keyTtl);
  }

  return {
    async join(w, c, participant) {
      const existing = await readFresh(w, c);
      const already = existing.find((p) => p.connectionId === participant.connectionId);

      // The cap counts people, not connections: rejoining from a second tab, or
      // a heartbeat arriving as the roster fills, must never be refused for
      // being the seventh.
      if (!already) {
        const people = new Set(existing.map((p) => p.userId));
        if (!people.has(participant.userId) && people.size >= MAX_HUDDLE_PARTICIPANTS) {
          return { ok: false, reason: 'full' };
        }
      }

      const at = now();
      await write(w, c, {
        connectionId: participant.connectionId,
        userId: participant.userId,
        muted: participant.muted ?? already?.muted ?? false,
        sharing: participant.sharing ?? already?.sharing ?? false,
        joinedAt: already?.joinedAt ?? at,
        seenAt: at,
      });

      return { ok: true, roster: await readFresh(w, c) };
    },

    async update(w, c, connectionId, patch) {
      const roster = await readFresh(w, c);
      const mine = roster.find((p) => p.connectionId === connectionId);
      // Not in the huddle: nothing to change, and inventing a row here would
      // let a socket appear in a call it never joined.
      if (!mine) return roster;

      await write(w, c, {
        ...mine,
        muted: patch.muted ?? mine.muted,
        sharing: patch.sharing ?? mine.sharing,
        seenAt: now(),
      });
      return readFresh(w, c);
    },

    async leave(w, c, connectionId) {
      await client.zrem(indexKey(w, c), connectionId);
      await client.hdel(detailKey(w, c), connectionId);
      return readFresh(w, c);
    },

    roster: readFresh,

    async active(w) {
      const channelIds = await client.smembers(activeKey(w));
      const live: Array<{ channelId: string; count: number }> = [];

      for (const channelId of channelIds) {
        const roster = await readFresh(w, channelId);
        const people = new Set(roster.map((p) => p.userId));
        if (people.size > 0) live.push({ channelId, count: people.size });
      }

      return live;
    },
  };
}

function parse(connectionId: string, raw: string): HuddleParticipant | null {
  try {
    const value = JSON.parse(raw) as Partial<HuddleParticipant>;
    if (typeof value.userId !== 'string' || typeof value.seenAt !== 'number') return null;
    return {
      connectionId,
      userId: value.userId,
      muted: value.muted === true,
      sharing: value.sharing === true,
      joinedAt: typeof value.joinedAt === 'number' ? value.joinedAt : value.seenAt,
      seenAt: value.seenAt,
    };
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/*  Signalling relay                                                           */
/* -------------------------------------------------------------------------- */

/**
 * One message between two browsers trying to connect to each other.
 *
 * `to` is a connection id, not a user id: the same person in two tabs is two
 * peers, and an offer meant for one of them is nonsense to the other.
 */
export interface HuddleSignal {
  workspaceId: string;
  channelId: string;
  from: string;
  fromUserId: string;
  /** Absent means "everyone in the huddle" — used for roster changes. */
  to?: string;
  kind: 'offer' | 'answer' | 'candidate' | 'roster' | 'left';
  payload: unknown;
}

export interface SignalRelay {
  publish(signal: HuddleSignal): Promise<void>;
  subscribe(workspaceId: string, listener: (signal: HuddleSignal) => void): Promise<() => void>;
  close(): Promise<void>;
}

interface RelayPublisher {
  publish(channel: string, message: string): Promise<unknown>;
}

interface RelaySubscriber {
  subscribe(...channels: string[]): Promise<unknown>;
  unsubscribe(...channels: string[]): Promise<unknown>;
  on(event: 'message', listener: (channel: string, message: string) => void): unknown;
  off(event: 'message', listener: (channel: string, message: string) => void): unknown;
}

/**
 * A prefix the event bus will never parse as a topic.
 *
 * Both fan-outs share one subscriber connection, so both see every message.
 * `parseTopic` requires the literal `stp`, which this is not — so the bus reads
 * one of these, fails to parse it, and drops it, which is exactly right.
 */
const RELAY_PREFIX = 'stprtc:1';

/** Fan-out for signalling, scoped per workspace. */
export function createSignalRelay(options: {
  publisher: RelayPublisher;
  subscriber: RelaySubscriber;
  onError?: (error: unknown) => void;
}): SignalRelay {
  const { publisher, subscriber } = options;
  const onError = options.onError ?? ((error) => console.error('huddle relay:', error));

  const listeners = new Map<string, Set<(signal: HuddleSignal) => void>>();

  const channelFor = (workspaceId: string) => `${RELAY_PREFIX}:${workspaceId}`;

  const onMessage = (channel: string, message: string) => {
    const holders = listeners.get(channel);
    if (!holders || holders.size === 0) return;

    let signal: HuddleSignal;
    try {
      signal = JSON.parse(message) as HuddleSignal;
    } catch {
      return;
    }
    // Shared infrastructure: anything that can reach Valkey can publish. A
    // signal with no channel or no sender has nowhere to go and no peer to be
    // from, so it is dropped rather than delivered to everyone.
    if (typeof signal?.channelId !== 'string' || typeof signal?.from !== 'string') return;

    for (const listener of holders) {
      try {
        listener(signal);
      } catch (error) {
        onError(error);
      }
    }
  };

  subscriber.on('message', onMessage);

  return {
    async publish(signal) {
      await publisher.publish(channelFor(signal.workspaceId), JSON.stringify(signal));
    },

    async subscribe(workspaceId, listener) {
      const channel = channelFor(workspaceId);
      let holders = listeners.get(channel);

      if (!holders) {
        holders = new Set();
        listeners.set(channel, holders);
        await subscriber.subscribe(channel);
      }
      holders.add(listener);

      let released = false;
      return () => {
        if (released) return;
        released = true;
        holders?.delete(listener);
        if (holders && holders.size === 0) {
          listeners.delete(channel);
          void Promise.resolve(subscriber.unsubscribe(channel)).catch(onError);
        }
      };
    },

    async close() {
      subscriber.off('message', onMessage);
      const channels = [...listeners.keys()];
      listeners.clear();
      if (channels.length > 0) {
        await Promise.resolve(subscriber.unsubscribe(...channels)).catch(onError);
      }
    },
  };
}
