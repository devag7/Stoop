/**
 * The WebSocket gateway.
 *
 * ## The design problem, and the answer
 *
 * Row-level security needs `sprintwire.workspace_id` set on the transaction
 * running each query. A request has a transaction to hang that on. A socket
 * that lives for hours does not.
 *
 * The answer is to stop treating the socket as a data path. It is not one:
 *
 *  - **Writes never come over it.** They go over tRPC, exactly as before.
 *  - **Inbound socket traffic is ephemeral** — presence, cursors, typing. That
 *    lives in Valkey and never touches Postgres, so there is no row for a
 *    policy to police.
 *  - **When a frame does need the database, it re-enters the choke point.** The
 *    membership check below is a real procedure call through
 *    `createCallerFactory`, with its own context, its own transaction and its
 *    own scope — the same path an HTTP request takes. There is still exactly
 *    one way to reach data.
 *
 * So a socket never holds a scope. It holds a *capability*: an identity, and
 * the set of workspaces whose membership has been proven for it. That
 * capability authorizes routing — which topics may be delivered — and nothing
 * else.
 *
 * ## A capability can go stale, and this is what that costs
 *
 * Someone removed from a workspace keeps a socket that believes otherwise.
 * Two things bound it. Anything authoritative re-checks in its own transaction
 * anyway, so no stale socket can *read* anything. And the gateway subscribes to
 * each workspace's membership topic, so a revocation published by the procedure
 * layer drops the matching sockets within a round trip.
 *
 * What remains is that a removed member could see presence and live events for
 * a few moments if that publish were ever missed. Those are facts already
 * public to everyone in the workspace, and the person was a member seconds ago.
 * That is the whole exposure, and it is why cursors are not stored in Postgres:
 * the ephemeral traffic is the only thing a stale socket can reach.
 */

import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

import { type AppRouter, type Context, createCallerFactory } from '@sprintwire/api';
import type { Actor, Session } from '@sprintwire/api';
import type { Database } from '@sprintwire/db';
import {
  type ParsedTopic,
  type PresenceStore,
  type RealtimeBus,
  type Subscription,
  type Topic,
  parseTopic,
  topics,
} from '@sprintwire/realtime';
import { WebSocket, WebSocketServer } from 'ws';

import { type ServerFrame, encode, readClientFrame } from './protocol.js';

/* -------------------------------------------------------------------------- */
/*  Tunables                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * How many topics one socket may hold.
 *
 * A board, its items, the user's own stream and a document or two is well under
 * this. The cap exists because each topic is a Valkey subscription this process
 * holds on the client's behalf, and one script asking for ten thousand would be
 * a denial of service against everyone else on the instance.
 */
const MAX_TOPICS_PER_SOCKET = 200;

/** Ephemeral frames per socket per second, before we stop forwarding them. */
const SIGNAL_RATE_PER_SECOND = 40;

/** How long a socket may go without a pong before it is assumed gone. */
const HEARTBEAT_MS = 30_000;

/**
 * Stop writing to a socket whose buffer is this far behind.
 *
 * A tab the OS has suspended stops reading but its connection stays open, and
 * events keep arriving. Without a ceiling the process holds every one of them
 * in memory on behalf of a client that will never read them — one asleep laptop
 * becoming a memory leak with a timer on it.
 */
const MAX_BUFFERED_BYTES = 1 * 1024 * 1024;

/* -------------------------------------------------------------------------- */
/*  Connections                                                                */
/* -------------------------------------------------------------------------- */

interface Connection {
  id: string;
  socket: WebSocket;
  actor: Actor;
  session: Session;
  /** Topic → the bus subscription held for it. */
  held: Map<string, Subscription>;
  /** Workspaces whose membership has been proven for this socket. */
  verified: Set<string>;
  /** Membership-revocation subscriptions, one per verified workspace. */
  watching: Map<string, Subscription>;
  alive: boolean;
  signals: { windowStartedAt: number; count: number };
}

export interface GatewayOptions {
  db: Database;
  bus: RealtimeBus;
  presence: PresenceStore;
  /**
   * The procedure router this gateway authorizes through.
   *
   * Injected rather than imported so the membership check is the same object
   * the HTTP surface serves — one router, one authorization model — and so a
   * test can stand up a gateway without building eighty-five procedures.
   */
  router: AppRouter;
  /**
   * Origins allowed to open a socket.
   *
   * Load-bearing, and the reason is easy to miss: a WebSocket upgrade is not
   * subject to the same-origin policy. The browser sends our cookies with a
   * handshake initiated by *any* page, so without this check a link the user
   * clicks could open an authenticated socket to their SprintWire and read
   * everything on it. `fetch` cannot do that; `new WebSocket` can.
   */
  allowedOrigins: string[];
  resolve: (request: IncomingMessage) => Promise<{ session: Session | null; actor: Actor | null }>;
  log?: {
    warn(payload: Record<string, unknown>, message: string): void;
    error(payload: Record<string, unknown>, message: string): void;
  };
}

export interface Gateway {
  /** Wire onto a server's `upgrade` event. */
  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void;
  /** Live connections. Diagnostics and tests. */
  size(): number;
  close(): Promise<void>;
}

export const REALTIME_PATH = '/api/realtime';

export function createGateway(options: GatewayOptions): Gateway {
  const { db, bus, presence, resolve, router, log } = options;
  const createCaller = createCallerFactory(router);
  const connections = new Set<Connection>();
  const server = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  let closed = false;

  /* ---------------------------------------------------------------------- */
  /*  Authorization                                                          */
  /* ---------------------------------------------------------------------- */

  /**
   * Prove this socket's user is a member of `workspaceId`, once.
   *
   * Goes through the procedure layer rather than querying `members` directly.
   * A second membership query here would be a second authorization model, and
   * the first thing to drift the day the first one changes — the whole point of
   * the choke point is that there is nowhere else to ask.
   */
  async function verify(connection: Connection, workspaceId: string): Promise<boolean> {
    if (connection.verified.has(workspaceId)) return true;

    const context: Context = {
      db,
      session: connection.session,
      actor: connection.actor,
      request: {},
    };

    try {
      // Not `members.findFirst`: `workspace.byId` runs the same middleware an
      // HTTP caller does, including the row-level security scope, so a
      // non-member reaches exactly the NOT_FOUND they would anywhere else.
      await createCaller(context).workspace.byId({ workspaceId, id: workspaceId });
    } catch {
      return false;
    }

    connection.verified.add(workspaceId);
    await watchMembership(connection, workspaceId);
    return true;
  }

  /**
   * Whether a proven member may watch this particular topic.
   *
   * Membership is necessary and not sufficient. Two scopes are narrower than
   * the workspace and are checked here rather than anywhere else:
   *
   *  - `user` is one person's own stream — notifications, their inbox. A
   *    colleague is a member of the same workspace and still has no business
   *    reading it.
   *  - `membership` is the gateway's own revocation channel. A client
   *    subscribing to it would learn who was added and removed, and could not
   *    do anything useful with it.
   */
  function mayWatch(connection: Connection, topic: string): boolean {
    const parsed = parseTopic(topic);
    if (!parsed) return false;
    if (!connection.verified.has(parsed.workspaceId)) return false;
    if (parsed.scope === 'membership') return false;
    if (parsed.scope === 'user' && parsed.id !== connection.actor.userId) return false;
    return true;
  }

  /**
   * The one scope workspace membership does not settle.
   *
   * A private channel sits inside the workspace boundary, so `verified` — which
   * records that this socket's user is a member of the workspace — says nothing
   * about whether they are in the conversation. `channel.byId` carries the
   * visibility predicate and answers NOT_FOUND for a channel the caller cannot
   * see, so asking it is the same question the HTTP caller asks, answered by the
   * same code.
   *
   * Deliberately not cached. Every other authorization here is a capability
   * proven once, but channel membership is revoked by someone else while this
   * socket is open, and a cached "yes" would keep delivering a conversation the
   * user has been removed from until they happen to reconnect. Subscribing is
   * rare — once per topic per socket — so the query is cheap where it matters.
   */
  async function mayWatchChannel(connection: Connection, scope: ParsedTopic): Promise<boolean> {
    if (scope.scope !== 'channel' || !scope.id) return true;

    const context: Context = {
      db,
      session: connection.session,
      actor: connection.actor,
      request: {},
    };

    try {
      await createCaller(context).channel.byId({ workspaceId: scope.workspaceId, id: scope.id });
      return true;
    } catch {
      return false;
    }
  }

  /* ---------------------------------------------------------------------- */
  /*  Revocation                                                             */
  /* ---------------------------------------------------------------------- */

  /**
   * Watch a workspace's membership channel for as long as this socket claims it.
   *
   * The gateway subscribes, not the client — see `mayWatch`. One subscription
   * per socket per workspace, released with the rest when it closes.
   */
  async function watchMembership(connection: Connection, workspaceId: string): Promise<void> {
    if (connection.watching.has(workspaceId)) return;

    const subscription = await bus.subscribe(topics.membership(workspaceId), (event) => {
      const payload = event.payload as { userId?: unknown } | null;
      // A membership event names the person it is about. Dropping every socket
      // in the workspace on one person's removal would sign out the whole team.
      if (payload?.userId !== connection.actor.userId) return;
      void revoke(connection, workspaceId);
    });

    connection.watching.set(workspaceId, subscription);
  }

  /** Drop everything this socket holds for a workspace it may no longer see. */
  async function revoke(connection: Connection, workspaceId: string): Promise<void> {
    connection.verified.delete(workspaceId);
    send(connection, { t: 'revoked', workspaceId });

    const releases: Promise<void>[] = [];
    for (const [topic, subscription] of connection.held) {
      if (parseTopic(topic)?.workspaceId !== workspaceId) continue;
      connection.held.delete(topic);
      releases.push(subscription.release());
    }

    const watcher = connection.watching.get(workspaceId);
    if (watcher) {
      connection.watching.delete(workspaceId);
      releases.push(watcher.release());
    }

    await Promise.allSettled(releases);
  }

  /**
   * Tell everyone in a workspace who is in it.
   *
   * Local connections only. The presence *store* is shared — a second app
   * process reads the same Valkey and reports the same people — but the push is
   * in-process, so with more than one process a colleague on the other one
   * appears on the next heartbeat rather than immediately. That is a real gap
   * and a deliberate one: routing presence through the bus would put the
   * highest-frequency traffic in the product through fan-out to buy a few
   * seconds on a deployment shape the four-container default does not have.
   */
  async function broadcastPresence(workspaceId: string): Promise<void> {
    const users = await presence.list(workspaceId);
    for (const peer of connections) {
      if (!peer.verified.has(workspaceId)) continue;
      send(peer, { t: 'presence', workspaceId, users });
    }
  }

  /* ---------------------------------------------------------------------- */
  /*  Sending                                                                */
  /* ---------------------------------------------------------------------- */

  function send(connection: Connection, frame: ServerFrame): void {
    if (connection.socket.readyState !== WebSocket.OPEN) return;

    // A client that has stopped reading is not one to keep buffering for. See
    // MAX_BUFFERED_BYTES: closing it is kinder than holding its backlog, and it
    // will reconnect and refetch, which is the correct recovery anyway.
    if (connection.socket.bufferedAmount > MAX_BUFFERED_BYTES) {
      log?.warn(
        { connectionId: connection.id },
        'realtime: dropping a socket that stopped reading',
      );
      connection.socket.terminate();
      return;
    }

    connection.socket.send(encode(frame));
  }

  /* ---------------------------------------------------------------------- */
  /*  Frames                                                                 */
  /* ---------------------------------------------------------------------- */

  async function onFrame(connection: Connection, raw: string): Promise<void> {
    const parsed = readClientFrame(raw);
    if (!parsed.ok) {
      send(connection, { t: 'error', code: 'bad_frame', message: parsed.reason });
      return;
    }

    const frame = parsed.frame;

    switch (frame.t) {
      case 'ping':
        send(connection, { t: 'pong', ...(frame.id ? { id: frame.id } : {}) });
        return;

      case 'subscribe': {
        const scope = parseTopic(frame.topic);
        if (!scope) {
          send(connection, {
            t: 'error',
            ...(frame.id ? { id: frame.id } : {}),
            code: 'unknown_topic',
            message: 'that is not a topic this server publishes on',
          });
          return;
        }

        if (connection.held.size >= MAX_TOPICS_PER_SOCKET) {
          send(connection, {
            t: 'error',
            ...(frame.id ? { id: frame.id } : {}),
            code: 'too_many_topics',
            message: `a connection may watch at most ${MAX_TOPICS_PER_SOCKET} topics`,
          });
          return;
        }

        // Already held. Acked rather than refused: a client that reconnects and
        // replays its subscriptions is doing the right thing, and a second
        // subscription would leak a reference.
        if (connection.held.has(frame.topic)) {
          send(connection, { t: 'ack', ...(frame.id ? { id: frame.id } : {}), topic: frame.topic });
          return;
        }

        const allowed =
          (await verify(connection, scope.workspaceId)) &&
          mayWatch(connection, frame.topic) &&
          (await mayWatchChannel(connection, scope));

        if (!allowed) {
          // One code for "not a member" and "not your topic". Telling them apart
          // would make workspace ids probeable over a socket, which is the leak
          // the procedure layer's NOT_FOUND exists to prevent.
          send(connection, {
            t: 'error',
            ...(frame.id ? { id: frame.id } : {}),
            code: 'forbidden',
            message: 'you cannot watch that',
          });
          return;
        }

        const subscription = await bus.subscribe(frame.topic as Topic, (event) => {
          send(connection, { t: 'event', event });
        });

        // The socket may have closed while the subscribe was in flight. Without
        // this the subscription is held by a connection nobody will ever clean
        // up — the reference leak the refcounting exists to make impossible.
        if (connection.socket.readyState !== WebSocket.OPEN) {
          await subscription.release();
          return;
        }

        connection.held.set(frame.topic, subscription);
        send(connection, { t: 'ack', ...(frame.id ? { id: frame.id } : {}), topic: frame.topic });
        return;
      }

      case 'unsubscribe': {
        const subscription = connection.held.get(frame.topic);
        if (subscription) {
          connection.held.delete(frame.topic);
          await subscription.release();
        }
        // Acked either way. "Stop sending me this" has succeeded when the client
        // is not receiving it, which is true whether or not it ever was.
        send(connection, { t: 'ack', ...(frame.id ? { id: frame.id } : {}), topic: frame.topic });
        return;
      }

      case 'presence': {
        if (!(await verify(connection, frame.workspaceId))) {
          send(connection, {
            t: 'error',
            ...(frame.id ? { id: frame.id } : {}),
            code: 'forbidden',
            message: 'you cannot watch that',
          });
          return;
        }

        await presence.heartbeat(frame.workspaceId, {
          connectionId: connection.id,
          userId: connection.actor.userId,
          ...(frame.location ? { location: frame.location } : {}),
        });

        // Everyone in the workspace, not just the announcer.
        //
        // Replying only to the sender makes presence a poll: a colleague opening
        // the board would not appear until this tab's next heartbeat, ten
        // seconds later, and "who is here" that is ten seconds stale is not
        // presence. Broadcasting on every heartbeat is cheap — a heartbeat is
        // already once per tab per ten seconds — and makes someone arriving
        // visible within one of them.
        await broadcastPresence(frame.workspaceId);
        return;
      }

      case 'signal': {
        // Rate limited per socket. A cursor is sent on every mouse move, and a
        // client with a bug — or a script — would otherwise spend the whole
        // instance's fan-out budget on one pointer.
        if (!allowSignal(connection)) {
          send(connection, {
            t: 'error',
            code: 'rate_limited',
            message: 'too many cursor updates',
          });
          return;
        }

        // Only onto a topic this socket already watches. That check is what
        // stops a socket publishing into a workspace it merely knows the id of.
        if (!connection.held.has(frame.topic)) {
          send(connection, {
            t: 'error',
            code: 'forbidden',
            message: 'you cannot watch that',
          });
          return;
        }

        // Fanned out to this process's own sockets only, and not through the
        // bus. A cursor is worth microseconds; paying a Valkey round trip and a
        // JSON parse for something that expires before it lands is a poor
        // trade, and cross-process cursors are a Phase 3 problem when there is
        // more than one process to care about.
        for (const peer of connections) {
          if (peer === connection) continue;
          if (!peer.held.has(frame.topic)) continue;
          send(peer, {
            t: 'signal',
            topic: frame.topic,
            kind: frame.kind,
            userId: connection.actor.userId,
            connectionId: connection.id,
            ...(frame.detail ? { detail: frame.detail } : {}),
          });
        }
        return;
      }
    }
  }

  function allowSignal(connection: Connection): boolean {
    const now = Date.now();
    const window = connection.signals;
    if (now - window.windowStartedAt >= 1_000) {
      window.windowStartedAt = now;
      window.count = 0;
    }
    window.count += 1;
    return window.count <= SIGNAL_RATE_PER_SECOND;
  }

  /* ---------------------------------------------------------------------- */
  /*  Lifecycle                                                              */
  /* ---------------------------------------------------------------------- */

  async function teardown(connection: Connection): Promise<void> {
    connections.delete(connection);

    const releases = [
      ...[...connection.held.values()].map((s) => s.release()),
      ...[...connection.watching.values()].map((s) => s.release()),
    ];
    connection.held.clear();
    connection.watching.clear();

    // Presence is per connection, so this tab leaving is not the person
    // leaving. Best effort: a Valkey that is down will expire the entry anyway,
    // which is why the store ages entries out rather than trusting a goodbye.
    const workspaces = [...connection.verified];
    connection.verified.clear();

    await Promise.allSettled([
      ...releases,
      ...workspaces.map((workspaceId) => presence.leave(workspaceId, connection.id)),
    ]);

    // And tell whoever is left. Without this a closed tab lingers as an avatar
    // until it ages out, which is the one presence failure people actually
    // notice — being shown as present in a room you have left.
    if (!closed) {
      await Promise.allSettled(workspaces.map((workspaceId) => broadcastPresence(workspaceId)));
    }
  }

  const heartbeat = setInterval(() => {
    for (const connection of connections) {
      if (!connection.alive) {
        // Missed a whole interval. A socket whose TCP connection died without a
        // close frame looks identical to an idle one, and only a ping tells
        // them apart — otherwise its subscriptions are held until the process
        // restarts.
        connection.socket.terminate();
        continue;
      }
      connection.alive = false;
      connection.socket.ping();
    }
  }, HEARTBEAT_MS);
  // Do not hold the process open for a timer that only tidies sockets.
  heartbeat.unref?.();

  server.on(
    'connection',
    (socket: WebSocket, _request: IncomingMessage, context: { session: Session; actor: Actor }) => {
      const connection: Connection = {
        id: randomUUID(),
        socket,
        actor: context.actor,
        session: context.session,
        held: new Map(),
        verified: new Set(),
        watching: new Map(),
        alive: true,
        signals: { windowStartedAt: Date.now(), count: 0 },
      };

      connections.add(connection);
      send(connection, {
        t: 'ready',
        connectionId: connection.id,
        userId: connection.actor.userId,
      });

      socket.on('pong', () => {
        connection.alive = true;
      });

      socket.on('message', (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
        // Binary is not part of this protocol. Accepting it would mean deciding
        // what it means, and nothing needs it.
        if (isBinary) {
          send(connection, {
            t: 'error',
            code: 'bad_frame',
            message: 'binary frames are not accepted',
          });
          return;
        }

        void onFrame(connection, data.toString()).catch((error: unknown) => {
          log?.error({ err: error, connectionId: connection.id }, 'realtime: frame handler failed');
        });
      });

      socket.on('close', () => {
        void teardown(connection);
      });

      socket.on('error', (error: Error) => {
        log?.warn({ err: error, connectionId: connection.id }, 'realtime: socket error');
        void teardown(connection);
      });
    },
  );

  return {
    handleUpgrade(request, socket, head) {
      if (closed) {
        refuse(socket, 503, 'Service Unavailable');
        return;
      }

      const url = new URL(request.url ?? '/', 'http://localhost');
      if (url.pathname !== REALTIME_PATH) return;

      // The check that stops any website on the internet opening an
      // authenticated socket to this one. See `allowedOrigins`.
      const origin = request.headers.origin;
      if (!origin || !options.allowedOrigins.includes(origin)) {
        log?.warn({ origin }, 'realtime: refused an upgrade from an unexpected origin');
        refuse(socket, 403, 'Forbidden');
        return;
      }

      void resolve(request)
        .then(({ session, actor }) => {
          if (!session || !actor) {
            refuse(socket, 401, 'Unauthorized');
            return;
          }
          server.handleUpgrade(request, socket, head, (ws) => {
            server.emit('connection', ws, request, { session, actor });
          });
        })
        .catch((error: unknown) => {
          log?.error({ err: error }, 'realtime: upgrade failed');
          refuse(socket, 500, 'Internal Server Error');
        });
    },

    size: () => connections.size,

    async close() {
      closed = true;
      clearInterval(heartbeat);

      // Snapshot first. `teardown` removes from `connections`, so iterating it
      // afterwards walks an empty set and closes nothing — which leaves every
      // socket open, and an open socket keeps Node's HTTP server from ever
      // finishing `close()`. The symptom is a shutdown that hangs until the
      // orchestrator's patience runs out and SIGKILLs the process, taking any
      // in-flight request with it.
      const open = [...connections];
      for (const connection of open) connection.socket.close(1001, 'server shutting down');
      await Promise.allSettled(open.map((connection) => teardown(connection)));
      for (const connection of open) connection.socket.terminate();

      server.close();
    },
  };
}

/**
 * Refuse an upgrade with an HTTP response.
 *
 * Before the handshake completes there is no WebSocket to close, only a raw
 * socket — so the refusal has to be written as HTTP by hand.
 */
function refuse(socket: Duplex, status: number, message: string): void {
  socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}
