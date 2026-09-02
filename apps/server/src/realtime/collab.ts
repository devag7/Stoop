/**
 * The collaborative document server.
 *
 * Hocuspocus, in this process. Not a fifth container, and not a sidecar: the
 * four-container promise is what makes self-hosting one command, and a
 * collaboration server is a Node library before it is a service. See
 * docs/PROJECT.md §13.
 *
 * ## It has no database handle, deliberately
 *
 * The shape every example uses is to hand the persistence extension a
 * connection and let it read and write the document row. That would be a second
 * path to the data, and here it is not merely inelegant — `documents` is under
 * row-level security, so a writer without a workspace-scoped transaction is
 * refused by the policy. The fix would be to give it a connection that bypasses
 * the policy, and that connection is precisely what must not exist.
 *
 * So loading and saving go through `document.loadState` and `document.saveState`
 * like anything else: a procedure call, in a transaction, with the scope set,
 * for the user who is editing. A person who loses access to a workspace stops
 * being able to save the document in it, without anything here knowing that
 * rule.
 *
 * ## What the room name means
 *
 * `<workspaceId>:<documentId>`. Both, because authorization is per workspace and
 * a document id alone would need a lookup to find out which one — a lookup that
 * would have to happen outside any scope, which is the thing being avoided. The
 * workspace in the name is checked against the caller's membership before the
 * room opens.
 */

import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { Hocuspocus } from '@hocuspocus/server';
import { type AppRouter, type Context, createCallerFactory } from '@sprintwire/api';
import type { Actor, Session } from '@sprintwire/api';
import type { Database } from '@sprintwire/db';
import { type WebSocket, WebSocketServer } from 'ws';
import * as Y from 'yjs';

export const COLLAB_PATH = '/api/collab';

/**
 * The Yjs field TipTap keeps a document in.
 *
 * Both ends have to agree, and neither can discover it: an editor bound to
 * `default` and a server reading `content` see two empty documents and no error.
 */
export const COLLAB_FRAGMENT = 'default';

/** Wait this long after the last keystroke before writing to Postgres. */
const DEBOUNCE_MS = 2_000;

/** …but never go longer than this with unsaved changes. */
const MAX_DEBOUNCE_MS = 10_000;

export interface CollabOptions {
  db: Database;
  router: AppRouter;
  allowedOrigins: string[];
  resolve: (request: IncomingMessage) => Promise<{ session: Session | null; actor: Actor | null }>;
  log?: {
    warn(payload: Record<string, unknown>, message: string): void;
    error(payload: Record<string, unknown>, message: string): void;
  };
}

export interface Collab {
  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void;
  close(): Promise<void>;
}

/** What `onAuthenticate` proves and every later hook relies on. */
interface RoomContext {
  session: Session;
  actor: Actor;
  workspaceId: string;
  documentId: string;
}

export function createCollabServer(options: CollabOptions): Collab {
  const { db, router, resolve, log } = options;
  const createCaller = createCallerFactory(router);

  const callerFor = (context: RoomContext) =>
    createCaller({
      db,
      session: context.session,
      actor: context.actor,
      request: {},
    } satisfies Context);

  const hocuspocus = new Hocuspocus({
    name: 'sprintwire',
    debounce: DEBOUNCE_MS,
    maxDebounce: MAX_DEBOUNCE_MS,
    // Hocuspocus would otherwise keep an empty room alive after the last editor
    // leaves, holding the document in memory for nobody.
    quiet: true,

    /**
     * Who is opening this room, and may they.
     *
     * Runs once per connection, before any update is accepted. The membership
     * check is a real procedure call — `loadState` refuses a document in a
     * workspace the caller is not in, and refuses it as NOT_FOUND, which is the
     * same answer they would get over HTTP.
     */
    async onAuthenticate(data: { documentName: string; request: IncomingMessage }) {
      const room = parseRoom(data.documentName);
      if (!room) throw new Error('That is not a document.');

      // `data.token` is deliberately ignored. The credential is the session
      // cookie on the upgrade request, and it is read here the same way every
      // HTTP request reads it. The client sends a token only because Hocuspocus
      // waits for an authentication message before opening the room, and the
      // provider only sends one when a token is set — see the note in
      // `DocumentEditor`.
      const { session, actor } = await resolve(data.request);
      if (!session || !actor) throw new Error('Sign in to edit this document.');

      const context: RoomContext = { session, actor, ...room };

      // The authorization, and the load, are the same call. Doing them
      // separately would leave a window where membership was checked and the
      // document then read under a different assumption.
      await callerFor(context).document.loadState({
        workspaceId: room.workspaceId,
        id: room.documentId,
      });

      return context;
    },

    /**
     * Fill a fresh room from the stored state.
     *
     * A document nobody has typed in has no state, and that is not an error:
     * returning nothing starts an empty room, which is what a new page is.
     */
    async onLoadDocument(data: { context: unknown; document: Y.Doc }) {
      const context = data.context as RoomContext;
      const stored = await callerFor(context).document.loadState({
        workspaceId: context.workspaceId,
        id: context.documentId,
      });

      if (!stored.state) return data.document;

      // `applyUpdate` rather than assigning: the room may already hold updates
      // from an editor that connected while this load was in flight, and
      // replacing the document would discard them.
      Y.applyUpdate(data.document, new Uint8Array(stored.state));
      return data.document;
    },

    /**
     * Persist, on the debounce.
     *
     * The plain-text mirror is derived here rather than in the procedure
     * because this is the only place that has the document as a document. The
     * procedure receives bytes and a string; it has no Yjs and no opinion about
     * what the bytes mean, which is what keeps a CRDT library out of the
     * package every other procedure lives in.
     */
    async onStoreDocument(data: { context: unknown; document: Y.Doc }) {
      const context = data.context as RoomContext;

      await callerFor(context).document.saveState({
        workspaceId: context.workspaceId,
        id: context.documentId,
        state: Y.encodeStateAsUpdate(data.document),
        plaintext: extractText(data.document),
      });
    },
  });

  /**
   * Our own upgrade handling, as with the gateway.
   *
   * `handleConnection` wants a WebSocket that has already been through the
   * handshake — Hocuspocus does not do the upgrade itself when it is embedded
   * in someone else's server.
   */
  const sockets = new WebSocketServer({ noServer: true });
  sockets.on('connection', (socket: WebSocket, request: IncomingMessage) => {
    hocuspocus.handleConnection(socket as never, request);
  });

  return {
    handleUpgrade(request, socket, head) {
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (url.pathname !== COLLAB_PATH) return;

      // Same reasoning as the gateway's: a WebSocket handshake is not subject to
      // the same-origin policy, so without this any page the user visits could
      // open an authenticated editing session against their documents.
      const origin = request.headers.origin;
      if (!origin || !options.allowedOrigins.includes(origin)) {
        log?.warn({ origin }, 'collab: refused an upgrade from an unexpected origin');
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      sockets.handleUpgrade(request, socket, head, (ws) => {
        sockets.emit('connection', ws, request);
      });
    },

    async close() {
      sockets.close();
      await hocuspocus.destroy();
    },
  };
}

/**
 * `<workspaceId>:<documentId>`, or nothing.
 *
 * Strict about both halves. A room name is chosen by the client, and one that
 * parses loosely is a lookup somewhere else deciding which tenant this is.
 */
export function parseRoom(name: string): { workspaceId: string; documentId: string } | null {
  const parts = name.split(':');
  if (parts.length !== 2) return null;

  const [workspaceId, documentId] = parts;
  if (!workspaceId || !documentId) return null;
  if (!UUID.test(workspaceId) || !UUID.test(documentId)) return null;

  return { workspaceId, documentId };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The document as plain text, for search and embeddings.
 *
 * Walks the shared fragment rather than calling `toString()`, which returns the
 * XML serialisation — tags and all — and would put `<paragraph>` into the search
 * index. Block boundaries become newlines so that two paragraphs do not
 * concatenate into a word that was never written.
 *
 * Lossy on purpose. Nothing reconstructs a document from this.
 */
export function extractText(doc: Y.Doc): string {
  const fragment = doc.getXmlFragment(COLLAB_FRAGMENT);
  const lines: string[] = [];

  const walk = (node: Y.XmlElement | Y.XmlFragment | Y.XmlText | Y.XmlHook): void => {
    if (node instanceof Y.XmlText) {
      const current = lines.length > 0 ? lines[lines.length - 1] : undefined;
      lines[lines.length > 0 ? lines.length - 1 : 0] = `${current ?? ''}${node.toString()}`;
      return;
    }
    if (node instanceof Y.XmlElement || node instanceof Y.XmlFragment) {
      // A new block starts a new line. Inline marks are elements too, so only
      // the ones that are actually blocks should break — but erring towards more
      // newlines costs a search index nothing and a wrong join costs it a word.
      if (node instanceof Y.XmlElement) lines.push('');
      for (const child of node.toArray()) walk(child as Y.XmlElement | Y.XmlText);
    }
  };

  walk(fragment);

  return lines
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join('\n');
}
