/**
 * Conformance: the real `HocuspocusProvider` the web app ships, talking to the
 * document room over real WebSockets. If this passes, the editor cannot tell
 * the edge from the self-host Hocuspocus server.
 */

import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';

import { HocuspocusProvider } from '@hocuspocus/provider';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import * as Y from 'yjs';

import { type DocRoomPorts, type Editor, createDocRoom } from './core.js';

const WS = '00000000-0000-4000-8000-0000000000aa';
const DOC = '00000000-0000-4000-8000-0000000000dd';
const NAME = `${WS}:${DOC}`;
const ALICE: Editor = { userId: 'alice', sessionId: 's-alice' };
const BOB: Editor = { userId: 'bob', sessionId: 's-bob' };

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface Backend {
  saved: Uint8Array | null;
  saves: { editor: Editor; text: string }[];
  failSaves: boolean;
  pending: Uint8Array | null;
}

function textOf(state: Uint8Array): string {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return doc.getText('body').toString();
}

async function startRoom(backend: Backend, overrides: Partial<DocRoomPorts> = {}) {
  const server = new WebSocketServer({ port: 0 });
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const sockets = new Map<string, WebSocket>();

  const room = createDocRoom({
    name: NAME,
    workspaceId: WS,
    documentId: DOC,
    send: (id, bytes) => sockets.get(id)?.send(bytes),
    close: (id, code, reason) => sockets.get(id)?.close(code, reason),
    authenticate: async (token) => (token === 'alice' ? ALICE : token === 'bob' ? BOB : null),
    load: async () => backend.saved,
    save: async (editor, state) => {
      if (backend.failSaves) throw new Error('app down');
      backend.saved = state;
      backend.saves.push({ editor, text: textOf(state) });
    },
    pending: {
      get: () => backend.pending,
      set: (state) => {
        backend.pending = state;
      },
    },
    setTimer: (ms, run) => {
      const handle = setTimeout(run, ms);
      return () => clearTimeout(handle);
    },
    timings: { debounceMs: 30, maxDebounceMs: 200, persistMs: 10, retryMs: 50 },
    ...overrides,
  });

  server.on('connection', (socket) => {
    const id = randomUUID();
    sockets.set(id, socket);
    room.connect(id);
    socket.on('message', (data: Buffer) => void room.message(id, new Uint8Array(data)));
    socket.on('close', () => {
      sockets.delete(id);
      void room.disconnect(id);
    });
  });

  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        for (const socket of server.clients) socket.terminate();
        server.close(() => resolve());
      }),
  );
  return { room, url };
}

function connect(url: string, token: string) {
  const document = new Y.Doc();
  let failed: string | null = null;
  const provider = new HocuspocusProvider({
    url,
    name: NAME,
    document,
    token,
    WebSocketPolyfill: WebSocket as never,
    onAuthenticationFailed: ({ reason }) => {
      failed = reason;
    },
  });
  cleanups.push(() => provider.destroy());
  return {
    provider,
    document,
    text: () => document.getText('body').toString(),
    failed: () => failed,
    synced: () => waitFor(() => provider.isSynced),
  };
}

async function waitFor(check: () => boolean, timeoutMs = 3_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function blank(): Backend {
  return { saved: null, saves: [], failSaves: false, pending: null };
}

describe('document room, with the real Hocuspocus provider', () => {
  it('syncs two editors in both directions', async () => {
    const { url } = await startRoom(blank());
    const alice = connect(url, 'alice');
    const bob = connect(url, 'bob');
    await alice.synced();
    await bob.synced();

    alice.document.getText('body').insert(0, 'Hello');
    await waitFor(() => bob.text() === 'Hello');
    bob.document.getText('body').insert(5, ', world');
    await waitFor(() => alice.text() === 'Hello, world');
  });

  it('acknowledges every update, so the provider’s unsynced count clears', async () => {
    const { url } = await startRoom(blank());
    const alice = connect(url, 'alice');
    await alice.synced();
    alice.document.getText('body').insert(0, 'abc');
    alice.document.getText('body').insert(3, 'def');
    await waitFor(() => !alice.provider.hasUnsyncedChanges);
  });

  it('refuses a bad ticket, through the provider’s own failure callback', async () => {
    const { url } = await startRoom(blank());
    const mallory = connect(url, 'forged');
    await waitFor(() => mallory.failed() !== null);
    expect(mallory.failed()).toBe('permission-denied');
    expect(mallory.provider.isSynced).toBe(false);
  });

  it('serves what was saved before to a new editor', async () => {
    const seed = new Y.Doc();
    seed.getText('body').insert(0, 'from the database');
    const backend = blank();
    backend.saved = Y.encodeStateAsUpdate(seed);
    const { url } = await startRoom(backend);
    const bob = connect(url, 'bob');
    await bob.synced();
    await waitFor(() => bob.text() === 'from the database');
  });

  it('saves after a pause, as the person who made the change', async () => {
    const backend = blank();
    const { url } = await startRoom(backend);
    const alice = connect(url, 'alice');
    const bob = connect(url, 'bob');
    await alice.synced();
    await bob.synced();
    bob.document.getText('body').insert(0, 'bob wrote this');
    await waitFor(() => backend.saves.length > 0);
    expect(backend.saves.at(-1)).toEqual({ editor: BOB, text: 'bob wrote this' });
    expect(backend.pending).toBeNull();
  });

  it('credits each save to whoever changed the document last', async () => {
    const backend = blank();
    const { url } = await startRoom(backend);
    const alice = connect(url, 'alice');
    const bob = connect(url, 'bob');
    await alice.synced();
    await bob.synced();
    alice.document.getText('body').insert(0, 'a');
    await waitFor(() => backend.saves.length === 1);
    bob.document.getText('body').insert(1, 'b');
    await waitFor(() => backend.saves.length === 2);
    expect(backend.saves.map((s) => s.editor)).toEqual([ALICE, BOB]);
  });

  it('mirrors unsaved work into storage well before the save is due', async () => {
    const backend = blank();
    const { url } = await startRoom(backend, {
      timings: { debounceMs: 5_000, maxDebounceMs: 10_000, persistMs: 10, retryMs: 50 },
    });
    const alice = connect(url, 'alice');
    await alice.synced();
    alice.document.getText('body').insert(0, 'survives an eviction');
    await waitFor(() => backend.pending !== null);
    expect(textOf(backend.pending as Uint8Array)).toBe('survives an eviction');
    expect(backend.saves).toHaveLength(0);
  });

  it('shares awareness — who is here and where their caret is', async () => {
    const { url } = await startRoom(blank());
    const alice = connect(url, 'alice');
    const bob = connect(url, 'bob');
    await alice.synced();
    await bob.synced();
    alice.provider.setAwarenessField('user', { name: 'Alice' });
    await waitFor(() =>
      [...(bob.provider.awareness?.getStates().values() ?? [])].some(
        (state) => (state as { user?: { name?: string } }).user?.name === 'Alice',
      ),
    );
  });

  it('keeps unsaved work when the app is down, and recovers it in a fresh room', async () => {
    const backend = blank();
    backend.failSaves = true;
    const first = await startRoom(backend);
    const alice = connect(first.url, 'alice');
    await alice.synced();
    alice.document.getText('body').insert(0, 'not lost');
    await waitFor(() => backend.pending !== null && textOf(backend.pending) === 'not lost');
    expect(backend.saves).toHaveLength(0);

    // A new object after an eviction: same storage, empty memory.
    backend.failSaves = false;
    const second = await startRoom(backend);
    const bob = connect(second.url, 'bob');
    await bob.synced();
    await waitFor(() => bob.text() === 'not lost');
    await waitFor(() => backend.saves.some((s) => s.text === 'not lost'));
  });

  it('stops retrying a failed save once nobody is editing, keeping the work', async () => {
    const backend = blank();
    backend.failSaves = true;
    let attempts = 0;
    const { url } = await startRoom(backend, {
      save: async () => {
        attempts += 1;
        throw new Error('app down');
      },
    });
    const alice = connect(url, 'alice');
    await alice.synced();
    alice.document.getText('body').insert(0, 'kept');
    await waitFor(() => attempts > 0);

    alice.provider.destroy();
    await waitFor(() => backend.pending !== null && textOf(backend.pending) === 'kept');
    await new Promise((resolve) => setTimeout(resolve, 150));
    const settled = attempts;
    // retryMs is 50 here: a timer still running would have tried several times by now.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(attempts).toBe(settled);
    expect(textOf(backend.pending)).toBe('kept');
  });

  it('leaves no timer running once a document is open, so the object can sleep', async () => {
    const started: unknown[] = [];
    const stopped: unknown[] = [];
    const realSet = globalThis.setInterval;
    const realClear = globalThis.clearInterval;
    const setSpy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((
      ...args: Parameters<typeof setInterval>
    ) => {
      const handle = realSet(...args);
      started.push(handle);
      return handle;
    }) as typeof setInterval);
    const clearSpy = vi.spyOn(globalThis, 'clearInterval').mockImplementation(((
      handle: Parameters<typeof clearInterval>[0],
    ) => {
      stopped.push(handle);
      realClear(handle);
    }) as typeof clearInterval);
    cleanups.push(() => {
      setSpy.mockRestore();
      clearSpy.mockRestore();
    });

    const { room } = await startRoom(blank());
    await room.restore('only-socket', ALICE);
    expect(room.state().loaded).toBe(true);

    expect(started.length).toBeGreaterThan(0);
    expect(started.filter((handle) => !stopped.includes(handle))).toEqual([]);
    await room.disconnect('only-socket');
  });

  it('restores a socket that authenticated before an eviction, without a new ticket', async () => {
    const backend = blank();
    const seed = new Y.Doc();
    seed.getText('body').insert(0, 'saved');
    backend.saved = Y.encodeStateAsUpdate(seed);
    const { room } = await startRoom(backend);
    await room.restore('survivor', ALICE);
    expect(room.editorOf('survivor')).toEqual(ALICE);
    expect(room.state()).toMatchObject({ loaded: true, peers: 1 });
  });
});
