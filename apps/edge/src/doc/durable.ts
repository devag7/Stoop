/**
 * The Durable Object holding one collaborative document.
 *
 * Named `<workspaceId>:<documentId>`, so every editor of a document reaches the
 * same object and the same Y.Doc. Hibernatable sockets: each socket's editor
 * identity is in its attachment, so a socket that outlives an eviction is
 * restored without asking for its ticket again.
 *
 * Unsaved work is mirrored into SQLite at most once a second, which is what
 * makes an eviction or a deploy between saves lose nothing.
 */

import { DurableObject } from 'cloudflare:workers';

import { importTicketPublicKey, verifyTicket } from '@sprintwire/realtime';

import { createAppClient } from '../app-client.js';
import type { Env } from '../env.js';
import { type DocRoom, type Editor, createDocRoom } from './core.js';

type Attachment = { id: string; editor: Editor | null };

const ROOM_PATTERN =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export function parseRoom(room: string | null): { workspaceId: string; documentId: string } | null {
  const match = room ? ROOM_PATTERN.exec(room) : null;
  return match?.[1] && match[2] ? { workspaceId: match[1], documentId: match[2] } : null;
}

export class DocRoomObject extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  private room: DocRoom | null = null;
  private name: string | null = null;
  private publicKey: Promise<CryptoKey> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS pending (k INTEGER PRIMARY KEY CHECK (k = 1), state BLOB NOT NULL);
    `);
    this.name =
      this.sql.exec<{ v: string }>(`SELECT v FROM meta WHERE k = 'room'`).toArray()[0]?.v ?? null;
  }

  private core(): DocRoom {
    if (this.room) return this.room;
    const parsed = parseRoom(this.name);
    if (!parsed || !this.name) throw new Error('doc: no room bound yet');
    const { workspaceId, documentId } = parsed;
    const app = createAppClient({
      apiOrigin: this.env.API_ORIGIN,
      secret: this.env.EDGE_INTERNAL_KEY,
    });
    const sql = this.sql;
    const socket = (id: string) => this.ctx.getWebSockets(id)[0];

    this.room = createDocRoom({
      name: this.name,
      workspaceId,
      documentId,
      send: (id, bytes) => {
        const target = socket(id);
        if (!target || target.readyState !== WebSocket.OPEN) return;
        try {
          target.send(bytes);
        } catch {
          // Closed between the check and the send.
        }
      },
      close: (id, code, reason) => {
        try {
          socket(id)?.close(code, reason);
        } catch {
          // Already closed.
        }
      },
      authenticate: async (token) => {
        this.publicKey ??= importTicketPublicKey(this.env.EDGE_TICKET_PUBLIC_KEY);
        const result = await verifyTicket(await this.publicKey, token, 'collab');
        if (!result.ok) return null;
        if (result.claims.ws !== workspaceId || result.claims.doc !== documentId) return null;
        return { userId: result.claims.uid, sessionId: result.claims.sid };
      },
      load: (editor) =>
        app.loadDocument(
          { uid: editor.userId, sid: editor.sessionId, ws: workspaceId },
          documentId,
        ),
      save: (editor, state) =>
        app.saveDocument(
          { uid: editor.userId, sid: editor.sessionId, ws: workspaceId },
          documentId,
          state,
        ),
      pending: {
        get: () => {
          const row = sql
            .exec<{ state: ArrayBuffer }>('SELECT state FROM pending WHERE k = 1')
            .toArray()[0];
          return row ? new Uint8Array(row.state) : null;
        },
        set: (state) => {
          if (state) sql.exec('INSERT OR REPLACE INTO pending (k, state) VALUES (1, ?)', state);
          else sql.exec('DELETE FROM pending WHERE k = 1');
        },
      },
      setTimer: (ms, run) => {
        const handle = setTimeout(run, ms);
        return () => clearTimeout(handle);
      },
      log: (message, detail) => console.warn(message, detail ?? {}),
    });
    return this.room;
  }

  override async fetch(request: Request): Promise<Response> {
    const room = new URL(request.url).searchParams.get('room')?.toLowerCase() ?? null;
    if (!parseRoom(room) || !room) return new Response('bad room', { status: 400 });
    if (!this.name) {
      this.sql.exec(`INSERT OR REPLACE INTO meta (k, v) VALUES ('room', ?)`, room);
      this.name = room;
    } else if (this.name !== room) {
      return new Response('wrong room', { status: 400 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
    const id = crypto.randomUUID();
    this.ctx.acceptWebSocket(server, [id]);
    server.serializeAttachment({ id, editor: null } satisfies Attachment);
    this.core().connect(id);
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(socket: WebSocket, data: string | ArrayBuffer): Promise<void> {
    const attachment = socket.deserializeAttachment() as Attachment | null;
    if (!attachment || typeof data === 'string') return;
    const room = this.core();
    if (!room.has(attachment.id)) {
      if (attachment.editor) await room.restore(attachment.id, attachment.editor);
      else room.connect(attachment.id);
    }
    await room.message(attachment.id, new Uint8Array(data));
    // Remember who this socket is, so it survives the object being evicted.
    if (!attachment.editor) {
      const editor = room.editorOf(attachment.id);
      if (editor) socket.serializeAttachment({ id: attachment.id, editor } satisfies Attachment);
    }
  }

  override async webSocketClose(socket: WebSocket): Promise<void> {
    await this.forget(socket);
  }

  override async webSocketError(socket: WebSocket): Promise<void> {
    await this.forget(socket);
  }

  private async forget(socket: WebSocket): Promise<void> {
    const attachment = socket.deserializeAttachment() as Attachment | null;
    if (attachment && this.name) await this.core().disconnect(attachment.id);
  }
}
