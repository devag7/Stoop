/**
 * The Durable Object holding one workspace's sockets.
 *
 * Uses the WebSocket Hibernation API: between messages the object can be
 * evicted from memory while its sockets stay open, so an idle workspace costs
 * nothing. What must survive that lives outside memory:
 *
 *   - each socket's identity, in its serialized attachment;
 *   - each socket's subscriptions, in SQLite (up to 200 topics will not fit an
 *     attachment);
 *   - this object's workspace id, in SQLite.
 *
 * Presence and huddle rosters are memory-only by design — see `memory-kv.ts`.
 */

import { DurableObject } from 'cloudflare:workers';

import {
  type RealtimeEvent,
  type ServerFrame,
  authFrameSchema,
  encode,
  importTicketPublicKey,
  verifyTicket,
} from '@sprintwire/realtime';

import { createAppClient } from '../app-client.js';
import type { Env } from '../env.js';
import { createIceProvider } from '../ice.js';
import { createMemoryKv } from '../memory-kv.js';
import { type ConnectionState, type Hub, createHub } from './core.js';

/** A socket that has not presented a valid ticket within this long is closed. */
const AUTH_DEADLINE_MS = 10_000;

type Attachment =
  | { phase: 'pending'; id: string; openedAt: number }
  | ({ phase: 'open' } & ConnectionState);

export class WorkspaceHub extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  private hub: Hub | null = null;
  private workspaceId: string | null = null;
  private publicKey: Promise<CryptoKey> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS subs (conn TEXT NOT NULL, topic TEXT NOT NULL, PRIMARY KEY (conn, topic));
      CREATE INDEX IF NOT EXISTS subs_topic ON subs (topic);
    `);
    const row = this.sql
      .exec<{ v: string }>(`SELECT v FROM meta WHERE k = 'workspace'`)
      .toArray()[0];
    this.workspaceId = row?.v ?? null;
  }

  /* ---------------------------------------------------------------------- */
  /*  Wiring                                                                  */
  /* ---------------------------------------------------------------------- */

  private bindWorkspace(workspaceId: string): boolean {
    if (this.workspaceId) return this.workspaceId === workspaceId;
    this.sql.exec(`INSERT OR REPLACE INTO meta (k, v) VALUES ('workspace', ?)`, workspaceId);
    this.workspaceId = workspaceId;
    return true;
  }

  private socket(connectionId: string): WebSocket | undefined {
    return this.ctx.getWebSockets(connectionId)[0];
  }

  private attachment(socket: WebSocket): Attachment | null {
    return (socket.deserializeAttachment() as Attachment | null) ?? null;
  }

  private core(): Hub {
    if (this.hub) return this.hub;
    const workspaceId = this.workspaceId;
    if (!workspaceId) throw new Error('hub: no workspace bound yet');
    const app = createAppClient({
      apiOrigin: this.env.API_ORIGIN,
      secret: this.env.EDGE_INTERNAL_KEY,
    });
    const sql = this.sql;

    this.hub = createHub({
      workspaceId,
      kv: createMemoryKv(),
      iceServers: createIceProvider(this.env),
      authorize: ({ userId, sessionId, channelId }) =>
        app.authorize({ uid: userId, sid: sessionId, ws: workspaceId }, channelId),
      log: (message, detail) => console.warn(message, detail ?? {}),
      sockets: {
        send: (connectionId, frame: ServerFrame) => {
          const socket = this.socket(connectionId);
          if (!socket || socket.readyState !== WebSocket.OPEN) return;
          try {
            socket.send(encode(frame));
          } catch {
            // The socket closed between the check and the send; its close handler tidies up.
          }
        },
        close: (connectionId, code, reason) => {
          try {
            this.socket(connectionId)?.close(code, reason);
          } catch {
            // Already closed.
          }
        },
      },
      connections: {
        get: (connectionId) => {
          const socket = this.socket(connectionId);
          const attachment = socket ? this.attachment(socket) : null;
          return attachment?.phase === 'open' ? toState(attachment) : null;
        },
        put: (state) => {
          this.socket(state.id)?.serializeAttachment({
            phase: 'open',
            ...state,
          } satisfies Attachment);
        },
        delete: (connectionId) => {
          // The socket is closing; drop its identity so nothing more is sent to it.
          this.socket(connectionId)?.serializeAttachment(null);
        },
        all: () => {
          const states: ConnectionState[] = [];
          for (const socket of this.ctx.getWebSockets()) {
            const attachment = this.attachment(socket);
            if (attachment?.phase === 'open') states.push(toState(attachment));
          }
          return states;
        },
      },
      subscriptions: {
        add: (conn, topic) => {
          sql.exec('INSERT OR IGNORE INTO subs (conn, topic) VALUES (?, ?)', conn, topic);
        },
        remove: (conn, topic) => {
          sql.exec('DELETE FROM subs WHERE conn = ? AND topic = ?', conn, topic);
        },
        removeAll: (conn) => {
          sql.exec('DELETE FROM subs WHERE conn = ?', conn);
        },
        has: (conn, topic) =>
          sql.exec('SELECT 1 FROM subs WHERE conn = ? AND topic = ? LIMIT 1', conn, topic).toArray()
            .length > 0,
        count: (conn) =>
          Number(
            sql.exec<{ n: number }>('SELECT count(*) AS n FROM subs WHERE conn = ?', conn).one().n,
          ),
        holders: (topic) =>
          sql
            .exec<{ conn: string }>('SELECT conn FROM subs WHERE topic = ?', topic)
            .toArray()
            .map((row) => row.conn),
      },
    });
    return this.hub;
  }

  /* ---------------------------------------------------------------------- */
  /*  Entry points                                                            */
  /* ---------------------------------------------------------------------- */

  /** A WebSocket upgrade, routed here by the Worker for `?ws=<workspaceId>`. */
  override async fetch(request: Request): Promise<Response> {
    const workspaceId = new URL(request.url).searchParams.get('ws')?.toLowerCase();
    if (!workspaceId || !this.bindWorkspace(workspaceId)) {
      return new Response('wrong workspace', { status: 400 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
    const id = crypto.randomUUID();
    this.ctx.acceptWebSocket(server, [id]);
    server.serializeAttachment({ phase: 'pending', id, openedAt: Date.now() } satisfies Attachment);
    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null) await this.ctx.storage.setAlarm(Date.now() + AUTH_DEADLINE_MS);
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Committed events for this workspace, from the Worker's publish endpoint. */
  async publish(workspaceId: string, events: RealtimeEvent[]): Promise<void> {
    if (!this.bindWorkspace(workspaceId)) return;
    await this.core().publish(events);
  }

  override async webSocketMessage(socket: WebSocket, data: string | ArrayBuffer): Promise<void> {
    const attachment = this.attachment(socket);
    if (!attachment) return;

    if (attachment.phase === 'pending') {
      try {
        await this.authenticate(socket, attachment, data);
      } catch (error) {
        console.warn('hub: authentication failed', String(error));
        socket.serializeAttachment(null);
        socket.close(4401, 'invalid ticket');
      }
      return;
    }
    if (typeof data !== 'string') {
      socket.send(
        encode({ t: 'error', code: 'bad_frame', message: 'binary frames are not accepted' }),
      );
      return;
    }
    try {
      await this.core().frame(attachment.id, data);
    } catch (error) {
      // One bad frame must not take the socket down with an unhandled rejection.
      console.warn('hub: frame handler failed', String(error));
    }
  }

  override async webSocketClose(socket: WebSocket): Promise<void> {
    await this.forget(socket);
  }

  override async webSocketError(socket: WebSocket): Promise<void> {
    await this.forget(socket);
  }

  /** Closes sockets that never presented a ticket. */
  override async alarm(): Promise<void> {
    const cutoff = Date.now() - AUTH_DEADLINE_MS;
    let waiting = false;
    for (const socket of this.ctx.getWebSockets()) {
      const attachment = this.attachment(socket);
      if (attachment?.phase !== 'pending') continue;
      if (attachment.openedAt <= cutoff) socket.close(4401, 'no ticket');
      else waiting = true;
    }
    if (waiting) await this.ctx.storage.setAlarm(Date.now() + AUTH_DEADLINE_MS);
  }

  /* ---------------------------------------------------------------------- */
  /*  Helpers                                                                 */
  /* ---------------------------------------------------------------------- */

  private async authenticate(
    socket: WebSocket,
    attachment: Extract<Attachment, { phase: 'pending' }>,
    data: string | ArrayBuffer,
  ): Promise<void> {
    const refuse = () => {
      socket.serializeAttachment(null);
      socket.close(4401, 'invalid ticket');
    };
    if (typeof data !== 'string' || !this.workspaceId) return refuse();
    let frame: unknown;
    try {
      frame = JSON.parse(data);
    } catch {
      return refuse();
    }
    const parsed = authFrameSchema.safeParse(frame);
    if (!parsed.success) return refuse();

    this.publicKey ??= importTicketPublicKey(this.env.EDGE_TICKET_PUBLIC_KEY);
    const result = await verifyTicket(await this.publicKey, parsed.data.ticket, 'realtime');
    if (!result.ok || result.claims.ws !== this.workspaceId) return refuse();

    await this.core().open({
      id: attachment.id,
      userId: result.claims.uid,
      sessionId: result.claims.sid,
    });
  }

  private async forget(socket: WebSocket): Promise<void> {
    const attachment = this.attachment(socket);
    if (attachment?.phase === 'open' && this.workspaceId) {
      await this.core().close(attachment.id, toState(attachment));
    } else if (attachment) this.sql.exec('DELETE FROM subs WHERE conn = ?', attachment.id);
  }
}

function toState(attachment: Extract<Attachment, { phase: 'open' }>): ConnectionState {
  return {
    id: attachment.id,
    userId: attachment.userId,
    sessionId: attachment.sessionId,
    huddling: attachment.huddling ?? [],
  };
}
