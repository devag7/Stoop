/**
 * One workspace's live connections — the hosted mode's gateway.
 *
 * This is `apps/server/src/realtime/gateway.ts` re-expressed for a Durable
 * Object: same frames, same limits, same refusals, so the browser cannot tell
 * which one it is talking to. What changes is where things live:
 *
 *   - Identity comes from a ticket the app signed, verified before `open`.
 *     Membership of this workspace is what the ticket certifies; nothing else
 *     may be watched on this socket.
 *   - Channel visibility is asked of the app (`authorize`), which answers by
 *     running `channel.byId` as the user. The edge never reads the database.
 *   - Every socket for the workspace is here, so presence, typing, cursors and
 *     huddle signalling reach everyone directly — no relay between processes.
 *
 * Pure logic over injected ports, so it is tested in Node without workerd; the
 * Durable Object in `durable.ts` is the thin part that touches Cloudflare.
 */

import {
  type HuddleParticipant,
  MAX_HUDDLE_PARTICIPANTS,
  type RealtimeEvent,
  type ServerFrame,
  createHuddleStore,
  createPresenceStore,
  parseTopic,
  readClientFrame,
  topics,
} from '@sprintwire/realtime';

import type { MemoryKv } from '../memory-kv.js';

export const MAX_TOPICS_PER_SOCKET = 200;
export const SIGNAL_RATE_PER_SECOND = 40;
/** How long a channel decision is trusted before the app is asked again. */
export const AUTHORIZE_CACHE_MS = 60_000;
/** Close code for "your access to this workspace ended". Clients do not reconnect on it. */
export const CLOSE_REVOKED = 4403;

export interface ConnectionState {
  id: string;
  userId: string;
  sessionId: string;
  /** `workspaceId/channelId` for each huddle this connection is in. */
  huddling: string[];
}

/** The sockets themselves. */
export interface HubSockets {
  send(connectionId: string, frame: ServerFrame): void;
  close(connectionId: string, code: number, reason: string): void;
}

/** Connection identity, which must survive the object hibernating. */
export interface HubConnections {
  get(connectionId: string): ConnectionState | null;
  put(state: ConnectionState): void;
  delete(connectionId: string): void;
  all(): ConnectionState[];
}

/** Which connection watches which topic — up to 200 each, so not in a socket attachment. */
export interface HubSubscriptions {
  add(connectionId: string, topic: string): void;
  remove(connectionId: string, topic: string): void;
  removeAll(connectionId: string): void;
  has(connectionId: string, topic: string): boolean;
  count(connectionId: string): number;
  holders(topic: string): string[];
}

export interface HubOptions {
  workspaceId: string;
  sockets: HubSockets;
  connections: HubConnections;
  subscriptions: HubSubscriptions;
  kv: MemoryKv;
  /** May this user see this channel? The app answers, as that user. */
  authorize(input: { userId: string; sessionId: string; channelId: string }): Promise<boolean>;
  iceServers(): Promise<unknown[]>;
  now?: () => number;
  log?: (message: string, detail?: Record<string, unknown>) => void;
}

function huddleKey(workspaceId: string, channelId: string): string {
  return `${workspaceId}/${channelId}`;
}

export function createHub(options: HubOptions) {
  const { workspaceId, sockets, connections, subscriptions, kv } = options;
  const now = options.now ?? (() => Date.now());
  const log = options.log ?? (() => {});
  const presence = createPresenceStore({ client: kv, now });
  const huddles = createHuddleStore({ client: kv, now });
  /** `${userId}:${channelId}` → decision. Memory only: losing it costs one call. */
  const channelDecisions = new Map<string, { allowed: boolean; at: number }>();
  const signalWindows = new Map<string, { startedAt: number; count: number }>();

  const withId = (id: string | undefined) => (id ? { id } : {});

  function forbidden(connectionId: string, id?: string, message = 'you cannot watch that'): void {
    sockets.send(connectionId, { t: 'error', ...withId(id), code: 'forbidden', message });
  }

  async function mayWatchChannel(connection: ConnectionState, channelId: string): Promise<boolean> {
    const key = `${connection.userId}:${channelId}`;
    const cached = channelDecisions.get(key);
    if (cached && now() - cached.at < AUTHORIZE_CACHE_MS) return cached.allowed;
    let allowed = false;
    try {
      allowed = await options.authorize({
        userId: connection.userId,
        sessionId: connection.sessionId,
        channelId,
      });
    } catch (error) {
      // Fail closed, and do not cache the failure: the next attempt asks again.
      log('hub: channel authorization failed', { error: String(error) });
      return false;
    }
    channelDecisions.set(key, { allowed, at: now() });
    return allowed;
  }

  /** Mirrors the gateway's `mayWatch`, with this workspace standing in for "verified". */
  function mayWatch(connection: ConnectionState, topic: string): boolean {
    const parsed = parseTopic(topic);
    if (!parsed || parsed.workspaceId !== workspaceId) return false;
    if (parsed.scope === 'membership') return false;
    if (parsed.scope === 'user' && parsed.id !== connection.userId) return false;
    return true;
  }

  function allowSignal(connectionId: string): boolean {
    const at = now();
    let window = signalWindows.get(connectionId);
    if (!window || at - window.startedAt >= 1_000) {
      window = { startedAt: at, count: 0 };
      signalWindows.set(connectionId, window);
    }
    window.count += 1;
    return window.count <= SIGNAL_RATE_PER_SECOND;
  }

  async function broadcastPresence(): Promise<void> {
    const users = await presence.list(workspaceId);
    for (const peer of connections.all())
      sockets.send(peer.id, { t: 'presence', workspaceId, users });
  }

  function pushRoster(channelId: string, participants: HuddleParticipant[]): void {
    const topic = topics.channel(workspaceId, channelId);
    const key = huddleKey(workspaceId, channelId);
    for (const peer of connections.all()) {
      if (!subscriptions.has(peer.id, topic) && !peer.huddling.includes(key)) continue;
      sockets.send(peer.id, { t: 'huddle', workspaceId, channelId, participants });
    }
  }

  function relayRtc(
    from: ConnectionState,
    channelId: string,
    kind: string,
    payload: unknown,
    to?: string,
  ): void {
    const key = huddleKey(workspaceId, channelId);
    for (const peer of connections.all()) {
      if (to && peer.id !== to) continue;
      if (peer.id === from.id) continue;
      if (!peer.huddling.includes(key)) continue;
      sockets.send(peer.id, {
        t: 'rtc',
        workspaceId,
        channelId,
        from: from.id,
        fromUserId: from.userId,
        kind,
        payload,
      });
    }
  }

  async function leaveHuddle(connection: ConnectionState, channelId: string): Promise<void> {
    const key = huddleKey(workspaceId, channelId);
    connections.put({ ...connection, huddling: connection.huddling.filter((k) => k !== key) });
    const roster = await huddles.leave(workspaceId, channelId, connection.id);
    relayRtc(connection, channelId, 'left', null);
    pushRoster(channelId, roster);
  }

  /**
   * `known` is the identity the caller already holds: a socket in the middle of
   * closing may no longer be listed by the runtime, and its huddles and
   * presence still have to be cleared.
   */
  async function teardown(connectionId: string, known?: ConnectionState): Promise<void> {
    const connection = connections.get(connectionId) ?? known;
    if (!connection) return;
    for (const key of connection.huddling) {
      const channelId = key.split('/')[1];
      if (!channelId) continue;
      const current = connections.get(connectionId) ?? connection;
      await leaveHuddle(current, channelId).catch(() => undefined);
    }
    subscriptions.removeAll(connectionId);
    connections.delete(connectionId);
    signalWindows.delete(connectionId);
    await presence.leave(workspaceId, connectionId);
    await broadcastPresence();
  }

  async function revokeUser(userId: string): Promise<void> {
    for (const connection of connections.all()) {
      if (connection.userId !== userId) continue;
      sockets.send(connection.id, { t: 'revoked', workspaceId });
      await teardown(connection.id, connection);
      sockets.close(connection.id, CLOSE_REVOKED, 'access to this workspace ended');
    }
    for (const key of [...channelDecisions.keys()]) {
      if (key.startsWith(`${userId}:`)) channelDecisions.delete(key);
    }
  }

  return {
    /** A socket whose ticket has been verified. */
    async open(state: Omit<ConnectionState, 'huddling'>): Promise<void> {
      connections.put({ ...state, huddling: [] });
      const iceServers = await options.iceServers().catch(() => []);
      sockets.send(state.id, {
        t: 'ready',
        connectionId: state.id,
        userId: state.userId,
        ...(iceServers.length > 0 ? { iceServers } : {}),
      });
    },

    close: teardown,

    async frame(connectionId: string, raw: string): Promise<void> {
      const connection = connections.get(connectionId);
      if (!connection) return;
      const parsed = readClientFrame(raw);
      if (!parsed.ok) {
        sockets.send(connectionId, { t: 'error', code: 'bad_frame', message: parsed.reason });
        return;
      }
      const frame = parsed.frame;

      switch (frame.t) {
        case 'ping':
          sockets.send(connectionId, { t: 'pong', ...withId(frame.id) });
          return;

        case 'subscribe': {
          const scope = parseTopic(frame.topic);
          if (!scope) {
            sockets.send(connectionId, {
              t: 'error',
              ...withId(frame.id),
              code: 'unknown_topic',
              message: 'that is not a topic this server publishes on',
            });
            return;
          }
          if (subscriptions.has(connectionId, frame.topic)) {
            sockets.send(connectionId, { t: 'ack', ...withId(frame.id), topic: frame.topic });
            return;
          }
          if (subscriptions.count(connectionId) >= MAX_TOPICS_PER_SOCKET) {
            sockets.send(connectionId, {
              t: 'error',
              ...withId(frame.id),
              code: 'too_many_topics',
              message: `a connection may watch at most ${MAX_TOPICS_PER_SOCKET} topics`,
            });
            return;
          }
          const allowed =
            mayWatch(connection, frame.topic) &&
            (scope.scope !== 'channel' ||
              !scope.id ||
              (await mayWatchChannel(connection, scope.id)));
          if (!allowed) {
            forbidden(connectionId, frame.id);
            return;
          }
          // The socket may have gone while the app was being asked.
          if (!connections.get(connectionId)) return;
          subscriptions.add(connectionId, frame.topic);
          sockets.send(connectionId, { t: 'ack', ...withId(frame.id), topic: frame.topic });
          return;
        }

        case 'unsubscribe':
          subscriptions.remove(connectionId, frame.topic);
          sockets.send(connectionId, { t: 'ack', ...withId(frame.id), topic: frame.topic });
          return;

        case 'presence': {
          if (frame.workspaceId !== workspaceId) {
            forbidden(connectionId, frame.id);
            return;
          }
          await presence.heartbeat(workspaceId, {
            connectionId,
            userId: connection.userId,
            ...(frame.location ? { location: frame.location } : {}),
          });
          await broadcastPresence();
          return;
        }

        case 'signal': {
          if (!allowSignal(connectionId)) {
            sockets.send(connectionId, {
              t: 'error',
              code: 'rate_limited',
              message: 'too many cursor updates',
            });
            return;
          }
          if (!subscriptions.has(connectionId, frame.topic)) {
            forbidden(connectionId);
            return;
          }
          for (const peerId of subscriptions.holders(frame.topic)) {
            if (peerId === connectionId) continue;
            sockets.send(peerId, {
              t: 'signal',
              topic: frame.topic,
              kind: frame.kind,
              userId: connection.userId,
              connectionId,
              ...(frame.detail ? { detail: frame.detail } : {}),
            });
          }
          return;
        }

        case 'huddle': {
          const allowed =
            frame.workspaceId === workspaceId &&
            (await mayWatchChannel(connection, frame.channelId));
          if (!allowed) {
            forbidden(connectionId, frame.id);
            return;
          }
          const key = huddleKey(workspaceId, frame.channelId);
          switch (frame.action) {
            case 'roster': {
              const participants = await huddles.roster(workspaceId, frame.channelId);
              sockets.send(connectionId, {
                t: 'huddle',
                workspaceId,
                channelId: frame.channelId,
                participants,
              });
              return;
            }
            case 'join': {
              const result = await huddles.join(workspaceId, frame.channelId, {
                connectionId,
                userId: connection.userId,
                ...(frame.muted === undefined ? {} : { muted: frame.muted }),
                ...(frame.sharing === undefined ? {} : { sharing: frame.sharing }),
              });
              if (!result.ok) {
                sockets.send(connectionId, {
                  t: 'error',
                  ...withId(frame.id),
                  code: 'huddle_full',
                  message: `a huddle holds at most ${MAX_HUDDLE_PARTICIPANTS} people`,
                });
                return;
              }
              const current = connections.get(connectionId) ?? connection;
              if (!current.huddling.includes(key)) {
                connections.put({ ...current, huddling: [...current.huddling, key] });
              }
              pushRoster(frame.channelId, result.roster);
              return;
            }
            case 'update': {
              const roster = await huddles.update(workspaceId, frame.channelId, connectionId, {
                ...(frame.muted === undefined ? {} : { muted: frame.muted }),
                ...(frame.sharing === undefined ? {} : { sharing: frame.sharing }),
              });
              pushRoster(frame.channelId, roster);
              return;
            }
            case 'leave':
              await leaveHuddle(connection, frame.channelId);
              return;
          }
          return;
        }

        case 'rtc': {
          if (!allowSignal(connectionId)) {
            sockets.send(connectionId, {
              t: 'error',
              code: 'rate_limited',
              message: 'too many signals',
            });
            return;
          }
          if (
            frame.workspaceId !== workspaceId ||
            !connection.huddling.includes(huddleKey(workspaceId, frame.channelId))
          ) {
            forbidden(connectionId, undefined, 'you are not in that huddle');
            return;
          }
          relayRtc(connection, frame.channelId, frame.kind, frame.payload, frame.to);
          return;
        }
      }
    },

    /** Committed events from the app, already validated against their topics. */
    async publish(events: RealtimeEvent[]): Promise<void> {
      for (const event of events) {
        if (event.workspaceId !== workspaceId) continue;
        const scope = parseTopic(event.topic);
        if (!scope) continue;

        if (scope.scope === 'membership') {
          const userId = (event.payload as { userId?: unknown } | null)?.userId;
          if (typeof userId === 'string') await revokeUser(userId);
          continue;
        }
        // A change to who is in a channel makes cached answers about it stale.
        if (scope.scope === 'channel' && scope.id && event.type.startsWith('channel.')) {
          for (const key of [...channelDecisions.keys()]) {
            if (key.endsWith(`:${scope.id}`)) channelDecisions.delete(key);
          }
        }
        for (const holder of subscriptions.holders(event.topic)) {
          sockets.send(holder, { t: 'event', event });
        }
      }
    },
  };
}

export type Hub = ReturnType<typeof createHub>;
