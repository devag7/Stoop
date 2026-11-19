import { describe, expect, it } from 'vitest';

import type { WebSocketLike } from './client';
import { createRoutedClient, workspaceOfTopic } from './routed';

/**
 * The hosted edition's per-workspace sockets, presented as one client. What is
 * checked: each call reaches its own workspace's socket, with a ticket for that
 * workspace, and listeners hear sockets opened after they were added.
 */

const A = 'a0000000-0000-4000-8000-00000000000a';
const B = 'b0000000-0000-4000-8000-00000000000b';

class FakeSocket implements WebSocketLike {
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  onopen: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;

  constructor(readonly url: string) {}
  send(data: string) {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close() {
    this.readyState = 3;
    this.onclose?.({ code: 1000 });
  }
  /** Open, present the ticket, and be told `ready`. */
  accept() {
    this.readyState = 1;
    this.onopen?.({});
    this.deliver({ t: 'ready', connectionId: `k-${this.url}`, userId: 'u1' });
  }
  deliver(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function routed() {
  const sockets: FakeSocket[] = [];
  const asked: string[] = [];
  const client = createRoutedClient({
    edgeUrl: 'https://rt.example.com/',
    ticket: async (workspaceId) => {
      asked.push(workspaceId);
      return `ticket-for-${workspaceId}`;
    },
    socketFactory: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
    setTimer: () => 0,
    clearTimer: () => undefined,
  });
  const to = (workspaceId: string) =>
    sockets.find((socket) => socket.url.endsWith(`?ws=${workspaceId}`)) as FakeSocket;
  return { client, sockets, asked, to };
}

const event = (workspaceId: string, topic: string, seq: number) => ({
  t: 'event',
  event: {
    v: 1,
    id: `e${seq}`,
    seq,
    workspaceId,
    topic,
    type: 'message.created',
    at: new Date(0).toISOString(),
    payload: {},
  },
});

describe('workspaceOfTopic', () => {
  it('reads the workspace out of a topic, and nothing out of anything else', () => {
    expect(workspaceOfTopic(`stp:1:${A}:channel:c1`)).toBe(A);
    expect(workspaceOfTopic('stp:2:x:y')).toBeUndefined();
    expect(workspaceOfTopic('nonsense')).toBeUndefined();
  });
});

describe('one socket per workspace', () => {
  it('opens a socket for each workspace, each with its own ticket', async () => {
    const { client, sockets, asked, to } = routed();
    expect(sockets).toHaveLength(0);

    client.subscribe(`stp:1:${A}:channel:c1`, () => undefined);
    client.subscribe(`stp:1:${B}:channel:c2`, () => undefined);
    client.subscribe(`stp:1:${A}:channel:c3`, () => undefined);
    await settle();

    expect(sockets.map((socket) => socket.url)).toEqual([
      `wss://rt.example.com/realtime?ws=${A}`,
      `wss://rt.example.com/realtime?ws=${B}`,
    ]);
    expect(asked).toEqual([A, B]);

    to(A).accept();
    expect(to(A).sent[0]).toEqual({ t: 'auth', ticket: `ticket-for-${A}` });
    expect(
      to(A)
        .sent.filter((f) => f.t === 'subscribe')
        .map((f) => f.topic),
    ).toEqual([`stp:1:${A}:channel:c1`, `stp:1:${A}:channel:c3`]);
  });

  it('delivers a workspace’s events only to that workspace’s listeners', async () => {
    const { client, to } = routed();
    const heardA: number[] = [];
    const heardB: number[] = [];
    client.subscribe(`stp:1:${A}:channel:c1`, (e) => heardA.push(e.seq));
    client.subscribe(`stp:1:${B}:channel:c1`, (e) => heardB.push(e.seq));
    await settle();
    to(A).accept();
    to(B).accept();

    to(A).deliver(event(A, `stp:1:${A}:channel:c1`, 1));
    to(B).deliver(event(B, `stp:1:${B}:channel:c1`, 1));
    expect(heardA).toEqual([1]);
    expect(heardB).toEqual([1]);
  });

  it('sends a huddle and its signalling to the workspace it names', async () => {
    const { client, to } = routed();
    client.huddle('join', B, 'c9');
    client.rtc(B, 'c9', 'peer', 'offer', { sdp: 'x' });
    await settle();
    to(B).accept();
    // The join is remembered and replayed once the edge is ready; the offer was
    // sent before it was, and is gone, as on a dropped socket.
    expect(to(B).sent.map((f) => f.t)).toEqual(['auth', 'huddle']);
    client.rtc(B, 'c9', 'peer', 'answer', { sdp: 'y' });
    expect(to(B).sent.at(-1)).toMatchObject({ t: 'rtc', kind: 'answer', channelId: 'c9' });
  });

  it('lets a listener added early hear a socket opened later', async () => {
    const { client, to } = routed();
    const present: string[] = [];
    client.onPresence((workspaceId) => present.push(workspaceId));
    client.announce(B, { surface: 'channel', id: 'c1' });
    await settle();
    to(B).accept();
    to(B).deliver({ t: 'presence', workspaceId: B, users: [] });
    expect(present).toEqual([B]);
  });

  it('is open only once every socket is', async () => {
    const { client, to } = routed();
    expect(client.state()).toBe('closed');
    client.announce(A);
    client.announce(B);
    await settle();
    to(A).accept();
    expect(client.state()).toBe('connecting');
    to(B).accept();
    expect(client.state()).toBe('open');
    client.close();
    expect(client.state()).toBe('closed');
  });
});
