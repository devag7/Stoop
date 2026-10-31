import { describe, expect, it } from 'vitest';

import {
  CLOSE_NEEDS_TICKET,
  CLOSE_REVOKED,
  type WebSocketLike,
  createRealtimeClient,
} from './client';

/**
 * The hosted handshake: the socket is the edge's, which never sees the session
 * cookie, so the first frame is a ticket and nothing else may go before the
 * edge answers `ready`. What is checked is what the client does around that:
 * the order of frames, what it does with the edge's two close codes, and that
 * a failed ticket backs off instead of spinning.
 */

const WORKSPACE = 'a0000000-0000-4000-8000-000000000ff1';
const TOPIC = `stp:1:${WORKSPACE}:channel:c1`;

class FakeSocket implements WebSocketLike {
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  onopen: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;

  send(data: string) {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close() {
    this.closeWith(1000);
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  closeWith(code: number) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  deliver(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}

/** Lets the ticket promise settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function hostedClient(ticket: () => Promise<string>) {
  const sockets: FakeSocket[] = [];
  const timers: (() => void)[] = [];
  const tickets: string[] = [];
  const client = createRealtimeClient({
    url: `wss://rt.example.com/realtime?ws=${WORKSPACE}`,
    socketFactory: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    setTimer: (fn) => {
      timers.push(fn);
      return timers.length - 1;
    },
    clearTimer: () => undefined,
    authenticate: async () => {
      const value = await ticket();
      tickets.push(value);
      return value;
    },
  });
  return {
    client,
    sockets,
    tickets,
    latest: () => sockets[sockets.length - 1] as FakeSocket,
    /** Fire the reconnect timers, not the presence heartbeat. */
    reconnect: async () => {
      const pending = [...timers];
      timers.length = 0;
      for (const fn of pending) fn();
      await settle();
    },
  };
}

describe('the hosted handshake', () => {
  it('sends the ticket first and nothing else until the edge is ready', async () => {
    let n = 0;
    const { client, latest } = hostedClient(async () => `ticket-${++n}`);
    client.subscribe(TOPIC, () => undefined);
    client.announce(WORKSPACE, { surface: 'channel', id: 'c1' });
    await settle();

    const socket = latest();
    socket.open();
    expect(socket.sent).toEqual([{ t: 'auth', ticket: 'ticket-1' }]);
    expect(client.state()).toBe('connecting');

    // Asked for while waiting: held, not sent.
    client.subscribe(`stp:1:${WORKSPACE}:channel:c2`, () => undefined);
    expect(socket.sent).toHaveLength(1);

    socket.deliver({ t: 'ready', connectionId: 'k1', userId: 'u1' });
    expect(client.state()).toBe('open');
    expect(socket.sent.map((frame) => frame.t)).toEqual([
      'auth',
      'subscribe',
      'subscribe',
      'presence',
    ]);
  });

  it('comes back with a new ticket when the edge refuses one', async () => {
    let n = 0;
    const { client, latest, tickets, reconnect } = hostedClient(async () => `ticket-${++n}`);
    client.subscribe(TOPIC, () => undefined);
    await settle();
    latest().open();
    latest().closeWith(CLOSE_NEEDS_TICKET);
    expect(client.state()).toBe('closed');

    await reconnect();
    latest().open();
    expect(latest().sent[0]).toEqual({ t: 'auth', ticket: 'ticket-2' });
    expect(tickets).toEqual(['ticket-1', 'ticket-2']);
  });

  it('stops for good, and says why, when access to the workspace has ended', async () => {
    const { client, sockets, latest, reconnect } = hostedClient(async () => 'ticket');
    const errors: string[] = [];
    client.onError((error) => errors.push(error.code));
    await settle();
    latest().open();
    latest().deliver({ t: 'ready', connectionId: 'k1', userId: 'u1' });

    latest().closeWith(CLOSE_REVOKED);
    await reconnect();
    expect(sockets).toHaveLength(1);
    expect(client.state()).toBe('closed');
    expect(errors).toEqual(['revoked']);
  });

  it('backs off when no ticket can be had, rather than spinning', async () => {
    let fail = true;
    const { client, sockets, reconnect, latest } = hostedClient(async () => {
      if (fail) throw new Error('signed out');
      return 'ticket';
    });
    await settle();
    expect(sockets).toHaveLength(0);
    expect(client.state()).toBe('closed');

    fail = false;
    await reconnect();
    expect(sockets).toHaveLength(1);
    latest().open();
    expect(latest().sent[0]).toEqual({ t: 'auth', ticket: 'ticket' });
  });

  it('does not open anything after it was closed while a ticket was on its way', async () => {
    let release: (value: string) => void = () => undefined;
    const { client, sockets } = hostedClient(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );
    client.close();
    release('late');
    await settle();
    expect(sockets).toHaveLength(0);
  });
});
