import { describe, expect, it, vi } from 'vitest';

import { createRealtimeClient } from './client';
import type { WebSocketLike } from './client';

const WORKSPACE = 'a0000000-0000-4000-8000-000000000ff1';
const TOPIC = `stp:1:${WORKSPACE}:document:d1`;

/**
 * A socket that can be driven, and that remembers what was sent to it.
 *
 * The behaviour worth testing here is what the client does *around* the socket
 * — re-declaring subscriptions after a reconnect, holding one subscription for
 * many listeners, suppressing its own echo — none of which a real WebSocket
 * would make easier to observe.
 */
function fakeSocket() {
  const sockets: FakeSocket[] = [];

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
      this.drop();
    }

    /** Complete the handshake. */
    open() {
      this.readyState = 1;
      this.onopen?.({});
    }
    /** Lose the connection, the way a server restart does. */
    drop() {
      this.readyState = 3;
      this.onclose?.({});
    }
    deliver(frame: unknown) {
      this.onmessage?.({ data: JSON.stringify(frame) });
    }
    /** Everything sent, of one frame type. */
    ofType(type: string) {
      return this.sent.filter((frame) => frame.t === type);
    }
  }

  return {
    sockets,
    factory: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    latest: () => sockets[sockets.length - 1] as FakeSocket,
  };
}

/** A client wired to fake timers we fire by hand. */
function makeClient() {
  const transport = fakeSocket();
  const timers: (() => void)[] = [];
  const visibility = { hidden: false, onChange: (() => undefined) as () => void };

  const client = createRealtimeClient({
    url: 'ws://localhost/api/realtime',
    socketFactory: transport.factory,
    setTimer: (fn) => {
      timers.push(fn);
      return timers.length - 1;
    },
    clearTimer: () => undefined,
    isHidden: () => visibility.hidden,
    onVisibilityChange: (onChange) => {
      visibility.onChange = onChange;
      return () => undefined;
    },
  });

  return {
    client,
    transport,
    /** Hide or show the tab, as the browser would. */
    setHidden: (hidden: boolean) => {
      visibility.hidden = hidden;
      visibility.onChange();
    },
    /** Run whatever is scheduled — a reconnect, or a presence heartbeat. */
    runTimers: () => {
      const pending = [...timers];
      timers.length = 0;
      for (const fn of pending) fn();
    },
  };
}

function event(seq: number, extra: Record<string, unknown> = {}) {
  return {
    t: 'event',
    event: {
      v: 1,
      id: `e${seq}`,
      seq,
      workspaceId: WORKSPACE,
      topic: TOPIC,
      type: 'document.updated',
      at: new Date().toISOString(),
      payload: { id: 'w1' },
      ...extra,
    },
  };
}

describe('subscribing', () => {
  it('sends one subscribe however many listeners want the topic', async () => {
    const { client, transport } = makeClient();
    transport.latest().open();

    client.subscribe(TOPIC, () => undefined);
    client.subscribe(TOPIC, () => undefined);

    expect(transport.latest().ofType('subscribe')).toHaveLength(1);
  });

  it('unsubscribes when the last listener releases, and not before', async () => {
    const { client, transport } = makeClient();
    transport.latest().open();

    const first = client.subscribe(TOPIC, () => undefined);
    const second = client.subscribe(TOPIC, () => undefined);

    first();
    expect(transport.latest().ofType('unsubscribe')).toHaveLength(0);
    second();
    expect(transport.latest().ofType('unsubscribe')).toHaveLength(1);
  });

  it('ignores a second release of the same subscription', () => {
    const { client, transport } = makeClient();
    transport.latest().open();

    const release = client.subscribe(TOPIC, () => undefined);
    client.subscribe(TOPIC, () => undefined);

    release();
    release();
    release();

    expect(transport.latest().ofType('unsubscribe')).toHaveLength(0);
  });

  it('delivers an event to the listeners of its topic only', () => {
    const { client, transport } = makeClient();
    transport.latest().open();

    const mine = vi.fn();
    const other = vi.fn();
    client.subscribe(TOPIC, mine);
    client.subscribe(`stp:1:${WORKSPACE}:document:d2`, other);

    transport.latest().deliver(event(1));

    expect(mine).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
  });
});

describe('reconnecting', () => {
  it('re-declares every topic after the connection drops', () => {
    // The point of holding intent rather than commands: a view that never knew
    // the socket dropped must not have to re-subscribe itself.
    const { client, transport, runTimers } = makeClient();
    transport.latest().open();
    client.subscribe(TOPIC, () => undefined);

    transport.latest().drop();
    runTimers();
    transport.latest().open();

    expect(transport.sockets).toHaveLength(2);
    expect(transport.latest().ofType('subscribe')).toEqual([{ t: 'subscribe', topic: TOPIC }]);
  });

  it('keeps delivering events on the new connection', () => {
    const { client, transport, runTimers } = makeClient();
    transport.latest().open();

    const listener = vi.fn();
    client.subscribe(TOPIC, listener);

    transport.latest().drop();
    runTimers();
    transport.latest().open();
    transport.latest().deliver(event(5));

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('re-announces where this tab is looking', () => {
    const { client, transport, runTimers } = makeClient();
    transport.latest().open();
    client.announce(WORKSPACE, { surface: 'document', id: 'd1' });

    transport.latest().drop();
    runTimers();
    transport.latest().open();

    expect(transport.latest().ofType('presence')).toEqual([
      { t: 'presence', workspaceId: WORKSPACE, location: { surface: 'document', id: 'd1' } },
    ]);
  });

  it('sends no presence heartbeat while the tab is hidden, and announces again when shown', () => {
    const { client, transport, runTimers, setHidden } = makeClient();
    transport.latest().open();
    client.announce(WORKSPACE, { surface: 'document', id: 'd1' });
    const before = transport.latest().ofType('presence').length;

    setHidden(true);
    runTimers();
    expect(transport.latest().ofType('presence')).toHaveLength(before);

    setHidden(false);
    expect(transport.latest().ofType('presence')).toHaveLength(before + 1);

    runTimers();
    expect(transport.latest().ofType('presence')).toHaveLength(before + 2);
  });

  it('reports the connection state', () => {
    const { client, transport, runTimers } = makeClient();
    const states: string[] = [];
    client.onStateChange((state) => states.push(state));

    transport.latest().open();
    transport.latest().drop();
    runTimers();
    transport.latest().open();

    expect(states).toEqual(['open', 'closed', 'connecting', 'open']);
  });
});

describe('delivery', () => {
  it('delivers every event of one write, though they share a number', () => {
    // A reaction to someone's message sends their notification and the
    // reaction under one sequence number. Until Dec 2 the client dropped any
    // event at or below the highest number it had seen, so the author's tab
    // took the notification and lost the reaction.
    const { client, transport } = makeClient();
    transport.latest().open();
    const USER_TOPIC = `stp:1:${WORKSPACE}:user:u1`;
    const notification = vi.fn();
    const reaction = vi.fn();
    client.subscribe(USER_TOPIC, notification);
    client.subscribe(TOPIC, reaction);

    transport.latest().deliver(event(7, { topic: USER_TOPIC, type: 'notification.created' }));
    transport.latest().deliver(event(7, { id: 'e7b', type: 'message.reacted' }));

    expect(notification).toHaveBeenCalledTimes(1);
    expect(reaction).toHaveBeenCalledTimes(1);
  });

  it('delivers an event whose number is lower than one already seen', () => {
    // Two writes can publish in the opposite order to their numbers; both are
    // real changes, and listeners re-read rather than apply, so order is moot.
    const { client, transport } = makeClient();
    transport.latest().open();
    const listener = vi.fn();
    client.subscribe(TOPIC, listener);

    transport.latest().deliver(event(9));
    transport.latest().deliver(event(8));

    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe('revocation', () => {
  it('forgets a workspace it may no longer watch', () => {
    // Otherwise the next reconnect re-declares topics the server will refuse,
    // and the tab spends the rest of its life being told no.
    const { client, transport, runTimers } = makeClient();
    transport.latest().open();
    client.subscribe(TOPIC, () => undefined);
    client.announce(WORKSPACE);

    transport.latest().deliver({ t: 'revoked', workspaceId: WORKSPACE });
    transport.latest().drop();
    runTimers();
    transport.latest().open();

    expect(transport.latest().ofType('subscribe')).toEqual([]);
    expect(transport.latest().ofType('presence')).toEqual([]);
  });
});

describe('robustness', () => {
  it('ignores a frame that is not JSON', () => {
    const { client, transport } = makeClient();
    transport.latest().open();
    const listener = vi.fn();
    client.subscribe(TOPIC, listener);

    expect(() => transport.latest().onmessage?.({ data: 'not json' })).not.toThrow();
    expect(listener).not.toHaveBeenCalled();
  });

  it('drops a signal sent while disconnected rather than throwing', () => {
    // Losing a cursor position is the correct outcome: by the time the socket is
    // back it describes where the pointer was, not where it is.
    const { client } = makeClient();
    expect(() => client.signal(TOPIC, 'cursor', { x: 1, y: 2 })).not.toThrow();
  });
});

describe('catching up once a topic is live', () => {
  it('runs the topic’s catch-up when the server confirms it, and only that topic’s', () => {
    const { client, transport } = makeClient();
    const caughtUp: string[] = [];
    const other = `stp:1:${WORKSPACE}:document:d2`;
    client.subscribe(
      TOPIC,
      () => undefined,
      () => caughtUp.push(TOPIC),
    );
    client.subscribe(
      other,
      () => undefined,
      () => caughtUp.push(other),
    );
    transport.latest().open();

    transport.latest().deliver({ t: 'ack', topic: TOPIC });
    expect(caughtUp).toEqual([TOPIC]);
  });

  it('catches up again after a reconnect, which is when events were missed', () => {
    const { client, transport, runTimers } = makeClient();
    let caughtUp = 0;
    client.subscribe(
      TOPIC,
      () => undefined,
      () => caughtUp++,
    );
    transport.latest().open();
    transport.latest().deliver({ t: 'ack', topic: TOPIC });

    transport.latest().drop();
    runTimers();
    transport.latest().open();
    transport.latest().deliver({ t: 'ack', topic: TOPIC });
    expect(caughtUp).toBe(2);
  });

  it('forgets the catch-up once its subscriber has gone', () => {
    const { client, transport } = makeClient();
    let caughtUp = 0;
    const stop = client.subscribe(
      TOPIC,
      () => undefined,
      () => caughtUp++,
    );
    transport.latest().open();
    stop();
    transport.latest().deliver({ t: 'ack', topic: TOPIC });
    expect(caughtUp).toBe(0);
  });
});
