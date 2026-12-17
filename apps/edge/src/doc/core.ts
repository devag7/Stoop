/**
 * One collaborative document, speaking the Hocuspocus wire protocol.
 *
 * Self-host runs `@hocuspocus/server`, which needs Node's `ws` and cannot run in
 * a Worker. Rather than move the editor to a different provider — two client
 * code paths, two handshakes — this speaks the same protocol the browser's
 * `HocuspocusProvider` already uses, so the editor does not know which server
 * it reached.
 *
 * Every message is `varString documentName · varUint type · payload`:
 *
 *   0 Sync / 4 SyncReply   y-protocols sync (step 1, step 2, update)
 *   1 Awareness            y-protocols awareness update
 *   2 Auth                 Token → Authenticated | PermissionDenied
 *   3 QueryAwareness       "send me everyone's awareness"
 *   5 Stateless / 6 BroadcastStateless
 *   7 Close
 *   8 SyncStatus           ack for an applied update — without it the
 *                          provider's unsynced counter never clears
 *
 * Loading and saving go through the app (`document.loadState` / `saveState`
 * as the person editing), so the document is still only ever read or written
 * through the choke point. Between saves, the latest state is also kept in the
 * object's own storage, so an eviction before a save loses nothing.
 */

import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';

export const MessageType = {
  Sync: 0,
  Awareness: 1,
  Auth: 2,
  QueryAwareness: 3,
  SyncReply: 4,
  Stateless: 5,
  BroadcastStateless: 6,
  Close: 7,
  SyncStatus: 8,
} as const;

const AuthMessageType = { Token: 0, PermissionDenied: 1, Authenticated: 2 } as const;

/** Same debounce as the self-host collab server. */
export const SAVE_DEBOUNCE_MS = 2_000;
export const SAVE_MAX_DEBOUNCE_MS = 10_000;
/** How often the in-object copy of unsaved work is refreshed. */
export const PERSIST_INTERVAL_MS = 1_000;
/** A failed save is retried after this long. */
export const SAVE_RETRY_MS = 10_000;
/** Close code when a ticket is refused. */
export const CLOSE_UNAUTHORIZED = 4401;

export interface Editor {
  userId: string;
  sessionId: string;
}

export interface DocRoomPorts {
  /** `<workspaceId>:<documentId>` — what the provider names the document. */
  name: string;
  workspaceId: string;
  documentId: string;
  send(connectionId: string, message: Uint8Array): void;
  close(connectionId: string, code: number, reason: string): void;
  /** Verify a collab ticket; null if it is not valid for this document. */
  authenticate(token: string): Promise<Editor | null>;
  /** The saved state, through `document.loadState` as this editor. Null for a new document. */
  load(editor: Editor): Promise<Uint8Array | null>;
  save(editor: Editor, state: Uint8Array): Promise<void>;
  /** Unsaved work kept in the object's storage. */
  pending: {
    get(): Uint8Array | null;
    set(state: Uint8Array | null): void;
  };
  setTimer(ms: number, run: () => void): () => void;
  /** Overrides for tests; production uses the self-host collab server's values. */
  timings?: Partial<{
    debounceMs: number;
    maxDebounceMs: number;
    persistMs: number;
    retryMs: number;
  }>;
  now?: () => number;
  log?: (message: string, detail?: Record<string, unknown>) => void;
}

interface Peer {
  id: string;
  editor: Editor | null;
  /** Messages that arrived before the ticket was checked. */
  queue: Uint8Array[];
  /** Awareness client ids this connection introduced, removed when it leaves. */
  clients: Set<number>;
}

function message(
  name: string,
  type: number,
  write?: (encoder: encoding.Encoder) => void,
): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarString(encoder, name);
  encoding.writeVarUint(encoder, type);
  write?.(encoder);
  return encoding.toUint8Array(encoder);
}

/**
 * y-protocols' Awareness starts a 3-second interval to expire stale states and
 * never stops it until the document is destroyed. On a Durable Object a pending
 * timer keeps the object awake, so one open document room was billed all day
 * and used up the free plan's daily duration. The server has no state of its
 * own to renew, and a peer's states are removed when its socket closes, so the
 * check has nothing to do here.
 */
function stopAwarenessCheck(awareness: Awareness): void {
  const handle = (awareness as unknown as { _checkInterval?: ReturnType<typeof setInterval> })
    ._checkInterval;
  if (handle !== undefined) clearInterval(handle);
}

export function createDocRoom(ports: DocRoomPorts) {
  const now = ports.now ?? (() => Date.now());
  const log = ports.log ?? (() => {});
  const debounceMs = ports.timings?.debounceMs ?? SAVE_DEBOUNCE_MS;
  const maxDebounceMs = ports.timings?.maxDebounceMs ?? SAVE_MAX_DEBOUNCE_MS;
  const persistMs = ports.timings?.persistMs ?? PERSIST_INTERVAL_MS;
  const retryMs = ports.timings?.retryMs ?? SAVE_RETRY_MS;
  const peers = new Map<string, Peer>();

  let doc: Y.Doc | null = null;
  let awareness: Awareness | null = null;
  let loading: Promise<void> | null = null;

  let dirtySince: number | null = null;
  let lastEditor: Editor | null = null;
  let cancelSave: (() => void) | null = null;
  let cancelPersist: (() => void) | null = null;
  let saving: Promise<void> | null = null;

  function anyoneEditing(): boolean {
    return [...peers.values()].some((p) => p.editor);
  }

  function broadcast(bytes: Uint8Array): void {
    for (const peer of peers.values()) if (peer.editor) ports.send(peer.id, bytes);
  }

  function persistSoon(): void {
    if (cancelPersist) return;
    cancelPersist = ports.setTimer(persistMs, () => {
      cancelPersist = null;
      if (doc && dirtySince !== null) ports.pending.set(Y.encodeStateAsUpdate(doc));
    });
  }

  function scheduleSave(): void {
    if (dirtySince === null) return;
    cancelSave?.();
    const waited = now() - dirtySince;
    const delay = Math.max(0, Math.min(debounceMs, maxDebounceMs - waited));
    cancelSave = ports.setTimer(delay, () => {
      cancelSave = null;
      void flush();
    });
  }

  async function flush(): Promise<void> {
    if (saving) {
      await saving;
      if (dirtySince !== null) return flush();
      return;
    }
    if (!doc || dirtySince === null || !lastEditor) return;
    const editor = lastEditor;
    const state = Y.encodeStateAsUpdate(doc);
    const startedAt = now();
    saving = (async () => {
      try {
        await ports.save(editor, state);
        // Edits that arrived during the save keep the document dirty.
        if (dirtySince !== null && dirtySince <= startedAt) {
          dirtySince = null;
          ports.pending.set(null);
        }
      } catch (error) {
        ports.pending.set(state);
        cancelSave?.();
        cancelSave = null;
        // With nobody editing, stop here: the unsaved state is in storage and the
        // next editor to open the document recovers and saves it. A retry timer
        // would keep the object in memory (and billed) for as long as the app
        // refuses the save, which for a revoked session or a deleted document
        // is forever.
        if (!anyoneEditing()) {
          log('doc: save failed with nobody editing; kept for the next editor', {
            error: String(error),
          });
          return;
        }
        log('doc: save failed, keeping the unsaved state and retrying', { error: String(error) });
        cancelSave = ports.setTimer(retryMs, () => {
          cancelSave = null;
          void flush();
        });
      }
    })();
    try {
      await saving;
    } finally {
      saving = null;
    }
    if (dirtySince !== null && !cancelSave && anyoneEditing()) scheduleSave();
  }

  function attach(nextDoc: Y.Doc): void {
    doc = nextDoc;
    awareness = new Awareness(nextDoc);
    // The server holds no awareness state of its own.
    awareness.setLocalState(null);
    stopAwarenessCheck(awareness);

    nextDoc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === 'load') return;
      const peer = typeof origin === 'string' ? peers.get(origin) : undefined;
      if (peer?.editor) lastEditor = peer.editor;
      if (dirtySince === null) dirtySince = now();
      broadcast(
        message(ports.name, MessageType.Sync, (encoder) =>
          syncProtocol.writeUpdate(encoder, update),
        ),
      );
      persistSoon();
      scheduleSave();
    });

    awareness.on(
      'update',
      (
        { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
        origin: unknown,
      ) => {
        const peer = typeof origin === 'string' ? peers.get(origin) : undefined;
        if (peer) {
          for (const id of added) peer.clients.add(id);
          for (const id of removed) peer.clients.delete(id);
        }
        const changed = added.concat(updated, removed);
        if (changed.length === 0 || !awareness) return;
        const update = encodeAwarenessUpdate(awareness, changed);
        broadcast(
          message(ports.name, MessageType.Awareness, (encoder) =>
            encoding.writeVarUint8Array(encoder, update),
          ),
        );
      },
    );
  }

  async function ensureLoaded(editor: Editor): Promise<void> {
    if (doc) return;
    if (!loading) {
      loading = (async () => {
        const next = new Y.Doc();
        const saved = await ports.load(editor);
        if (saved) Y.applyUpdate(next, saved, 'load');
        // Unsaved work from before an eviction. Yjs merges are idempotent, so
        // applying it over the saved state is safe whether or not it was saved.
        const pending = ports.pending.get();
        attach(next);
        if (pending) {
          lastEditor = editor;
          Y.applyUpdate(next, pending, 'recovered');
        }
      })().finally(() => {
        loading = null;
      });
    }
    await loading;
  }

  function handle(peer: Peer, bytes: Uint8Array): void {
    if (!doc || !awareness) return;
    const decoder = decoding.createDecoder(bytes);
    const name = decoding.readVarString(decoder);
    if (name !== ports.name) return;
    const type = decoding.readVarUint(decoder);

    switch (type) {
      case MessageType.Sync:
      case MessageType.SyncReply: {
        const sub = decoding.readVarUint(decoder);
        if (sub === syncProtocol.messageYjsSyncStep1) {
          const step2 = message(ports.name, MessageType.Sync, (encoder) =>
            syncProtocol.readSyncStep1(decoder, encoder, doc as Y.Doc),
          );
          ports.send(peer.id, step2);
          // Then ask for whatever the client has that we do not. As a plain
          // Sync message: SyncReply (4) is only used by the 2.x server on its
          // internal path, and the 2.x provider rejects it as an unknown type.
          if (type === MessageType.Sync) {
            ports.send(
              peer.id,
              message(ports.name, MessageType.Sync, (encoder) =>
                syncProtocol.writeSyncStep1(encoder, doc as Y.Doc),
              ),
            );
          }
          return;
        }
        if (sub === syncProtocol.messageYjsSyncStep2 || sub === syncProtocol.messageYjsUpdate) {
          syncProtocol.readSyncStep2(decoder, doc, peer.id);
          ports.send(
            peer.id,
            message(ports.name, MessageType.SyncStatus, (encoder) =>
              encoding.writeVarUint(encoder, 1),
            ),
          );
          return;
        }
        log('doc: unknown sync message', { sub });
        return;
      }
      case MessageType.Awareness:
        applyAwarenessUpdate(awareness, decoding.readVarUint8Array(decoder), peer.id);
        return;
      case MessageType.QueryAwareness:
        sendAwareness(peer);
        return;
      case MessageType.Stateless:
        // No server-side stateless hooks exist in Stoop.
        return;
      case MessageType.BroadcastStateless: {
        const payload = decoding.readVarString(decoder);
        broadcast(
          message(ports.name, MessageType.Stateless, (encoder) =>
            encoding.writeVarString(encoder, payload),
          ),
        );
        return;
      }
      case MessageType.Close:
        ports.close(peer.id, 1000, 'provider_initiated');
        return;
      case MessageType.Auth:
        // Already authenticated: a provider recreated very fast. Harmless.
        return;
      default:
        log('doc: unknown message type', { type });
    }
  }

  function sendAwareness(peer: Peer): void {
    if (!awareness || awareness.getStates().size === 0) return;
    const update = encodeAwarenessUpdate(awareness, [...awareness.getStates().keys()]);
    ports.send(
      peer.id,
      message(ports.name, MessageType.Awareness, (encoder) =>
        encoding.writeVarUint8Array(encoder, update),
      ),
    );
  }

  return {
    connect(connectionId: string): void {
      peers.set(connectionId, { id: connectionId, editor: null, queue: [], clients: new Set() });
    },

    async message(connectionId: string, bytes: Uint8Array): Promise<void> {
      const peer = peers.get(connectionId);
      if (!peer) return;
      if (peer.editor) {
        handle(peer, bytes);
        return;
      }

      const decoder = decoding.createDecoder(bytes);
      const name = decoding.readVarString(decoder);
      const type = decoding.readVarUint(decoder);
      if (type !== MessageType.Auth) {
        // The provider sends its first sync before the auth reply arrives;
        // Hocuspocus queues those, and so does this.
        if (peer.queue.length < 64) peer.queue.push(bytes);
        return;
      }
      const deny = (reason: string) => {
        ports.send(
          connectionId,
          message(ports.name, MessageType.Auth, (encoder) => {
            encoding.writeVarUint(encoder, AuthMessageType.PermissionDenied);
            encoding.writeVarString(encoder, reason);
          }),
        );
        ports.close(connectionId, CLOSE_UNAUTHORIZED, reason);
        peers.delete(connectionId);
      };
      if (name !== ports.name || decoding.readVarUint(decoder) !== AuthMessageType.Token) {
        deny('permission-denied');
        return;
      }
      const editor = await ports.authenticate(decoding.readVarString(decoder));
      if (!editor) {
        deny('permission-denied');
        return;
      }
      try {
        await ensureLoaded(editor);
      } catch (error) {
        log('doc: load failed', { error: String(error) });
        deny('permission-denied');
        return;
      }
      if (!peers.has(connectionId)) return;
      peer.editor = editor;
      ports.send(
        connectionId,
        message(ports.name, MessageType.Auth, (encoder) => {
          encoding.writeVarUint(encoder, AuthMessageType.Authenticated);
          encoding.writeVarString(encoder, 'read-write');
        }),
      );
      sendAwareness(peer);
      const queued = peer.queue.splice(0);
      for (const bytesQueued of queued) handle(peer, bytesQueued);
    },

    /**
     * A socket that authenticated before the object was evicted from memory.
     * Its ticket was checked then; the document is reloaded through the app
     * as that editor before anything it sends is applied.
     */
    async restore(connectionId: string, editor: Editor): Promise<void> {
      if (peers.has(connectionId)) return;
      peers.set(connectionId, { id: connectionId, editor, queue: [], clients: new Set() });
      await ensureLoaded(editor);
    },

    has(connectionId: string): boolean {
      return peers.has(connectionId);
    },

    editorOf(connectionId: string): Editor | null {
      return peers.get(connectionId)?.editor ?? null;
    },

    async disconnect(connectionId: string): Promise<void> {
      const peer = peers.get(connectionId);
      peers.delete(connectionId);
      if (peer && awareness && peer.clients.size > 0) {
        removeAwarenessStates(awareness, [...peer.clients], null);
      }
      // The last person left: save now rather than waiting out the debounce.
      if ([...peers.values()].every((p) => !p.editor)) await flush();
    },

    flush,

    /** Diagnostics and tests. */
    state(): { loaded: boolean; dirty: boolean; peers: number } {
      return { loaded: doc !== null, dirty: dirtySince !== null, peers: peers.size };
    },
  };
}

export type DocRoom = ReturnType<typeof createDocRoom>;
