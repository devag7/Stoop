import { describe, expect, it, vi } from 'vitest';

import { createInMemoryBus, createValkeyBus } from './bus.js';
import type { PublisherClient, SubscriberClient } from './bus.js';
import { type RealtimeEvent, createEvent, topics } from './events.js';

const WORKSPACE = '00000000-0000-0000-0000-000000000ff1';
const OTHER = '00000000-0000-0000-0000-000000000ff9';
const PROJECT = '11111111-1111-4111-8111-111111111111';

/**
 * A Valkey stand-in that records the commands it was given.
 *
 * The assertions below are mostly about *what was sent to Valkey*, because the
 * property under test is that a process holds one subscription per topic no
 * matter how many sockets want it — which is invisible from the receiving end.
 */
function fakeValkey() {
  const commands: string[] = [];
  let handler: ((channel: string, message: string) => void) | undefined;
  const subscribed = new Set<string>();
  /** Resolvers for commands a test wants to hold open. */
  const gates = new Map<string, () => void>();

  const publisher: PublisherClient = {
    publish: async (channel, message) => {
      commands.push(`publish ${channel}`);
      // Real pub/sub delivers to subscribers of that exact channel only.
      if (subscribed.has(channel)) handler?.(channel, message);
      return 1;
    },
  };

  const subscriber: SubscriberClient = {
    subscribe: async (channel) => {
      commands.push(`subscribe ${channel}`);
      await hold(`subscribe ${channel}`);
      subscribed.add(channel);
      return 1;
    },
    unsubscribe: async (channel) => {
      commands.push(`unsubscribe ${channel}`);
      await hold(`unsubscribe ${channel}`);
      subscribed.delete(channel);
      return 1;
    },
    on: (_event, listener) => {
      handler = listener;
      return undefined;
    },
  };

  async function hold(key: string): Promise<void> {
    const gate = gates.get(key);
    if (!gate) return;
    gates.delete(key);
    await new Promise<void>((resolve) => {
      gate();
      // One microtask turn is enough to let the test interleave a second call.
      queueMicrotask(resolve);
    });
  }

  return {
    publisher,
    subscriber,
    commands,
    subscribed,
    /** Deliver a raw message as though Valkey had, bypassing `publish`. */
    deliver: (channel: string, message: string) => handler?.(channel, message),
    countOf: (command: string) => commands.filter((entry) => entry === command).length,
  };
}

function event(topic = topics.project(WORKSPACE, PROJECT), seq = 1): RealtimeEvent {
  return createEvent({
    seq,
    workspaceId: WORKSPACE,
    topic,
    type: 'workItem.moved',
    payload: { id: 'w1' },
  });
}

describe('reference counting', () => {
  it('subscribes to a topic once however many listeners want it', async () => {
    // The reason the pattern exists: hundreds of sockets on one board must be
    // one SUBSCRIBE, not hundreds.
    const valkey = fakeValkey();
    const bus = createValkeyBus(valkey);
    const topic = topics.project(WORKSPACE, PROJECT);

    await bus.subscribe(topic, () => undefined);
    await bus.subscribe(topic, () => undefined);
    await bus.subscribe(topic, () => undefined);

    expect(valkey.countOf(`subscribe ${topic}`)).toBe(1);
    expect(bus.size()).toBe(1);
  });

  it('holds the subscription until the last listener releases', async () => {
    const valkey = fakeValkey();
    const bus = createValkeyBus(valkey);
    const topic = topics.project(WORKSPACE, PROJECT);

    const first = await bus.subscribe(topic, () => undefined);
    const second = await bus.subscribe(topic, () => undefined);

    await first.release();
    expect(valkey.countOf(`unsubscribe ${topic}`)).toBe(0);
    expect(valkey.subscribed.has(topic)).toBe(true);

    await second.release();
    expect(valkey.countOf(`unsubscribe ${topic}`)).toBe(1);
    expect(bus.size()).toBe(0);
  });

  it('ignores a second release of the same subscription', async () => {
    // A socket can close while an error handler is already tearing the same
    // subscription down. A double decrement would unsubscribe a topic other
    // sockets are still watching — fan-out stops for everyone, silently.
    const valkey = fakeValkey();
    const bus = createValkeyBus(valkey);
    const topic = topics.project(WORKSPACE, PROJECT);

    const first = await bus.subscribe(topic, () => undefined);
    await bus.subscribe(topic, () => undefined);

    await first.release();
    await first.release();
    await first.release();

    expect(valkey.countOf(`unsubscribe ${topic}`)).toBe(0);
    expect(valkey.subscribed.has(topic)).toBe(true);
  });

  it('leaves nothing registered when SUBSCRIBE fails', async () => {
    // A listener attached to a topic the process is not subscribed to looks
    // connected and receives nothing at all.
    const valkey = fakeValkey();
    const failing: SubscriberClient = {
      ...valkey.subscriber,
      subscribe: async () => {
        throw new Error('connection reset');
      },
    };
    const bus = createValkeyBus({ publisher: valkey.publisher, subscriber: failing });

    await expect(
      bus.subscribe(topics.project(WORKSPACE, PROJECT), () => undefined),
    ).rejects.toThrow(/connection reset/);
    expect(bus.size()).toBe(0);
  });

  it('does not resolve a second subscribe before the first has landed', async () => {
    // Both callers must be able to treat `subscribe()` resolving as "messages
    // from here on are mine". If the second returned early it would miss
    // anything published in the gap and never know.
    const valkey = fakeValkey();
    const bus = createValkeyBus(valkey);
    const topic = topics.project(WORKSPACE, PROJECT);

    const both = Promise.all([
      bus.subscribe(topic, () => undefined),
      bus.subscribe(topic, () => undefined),
    ]);

    await both;
    expect(valkey.countOf(`subscribe ${topic}`)).toBe(1);
    expect(valkey.subscribed.has(topic)).toBe(true);
  });

  it('re-subscribes when a topic is wanted again after its last release', async () => {
    const valkey = fakeValkey();
    const bus = createValkeyBus(valkey);
    const topic = topics.project(WORKSPACE, PROJECT);

    const first = await bus.subscribe(topic, () => undefined);
    await first.release();
    await bus.subscribe(topic, () => undefined);

    expect(valkey.countOf(`subscribe ${topic}`)).toBe(2);
    expect(valkey.subscribed.has(topic)).toBe(true);
  });
});

describe('delivery', () => {
  it('gives an event to every listener on its topic', async () => {
    const valkey = fakeValkey();
    const bus = createValkeyBus(valkey);
    const topic = topics.project(WORKSPACE, PROJECT);

    const seen: number[] = [];
    await bus.subscribe(topic, (received) => seen.push(received.seq));
    await bus.subscribe(topic, (received) => seen.push(received.seq));

    await bus.publish(event(topic, 42));
    expect(seen).toEqual([42, 42]);
  });

  it('gives it to nobody on another topic', async () => {
    const valkey = fakeValkey();
    const bus = createValkeyBus(valkey);

    const other = vi.fn();
    await bus.subscribe(topics.project(OTHER, PROJECT), other);
    await bus.subscribe(topics.project(WORKSPACE, PROJECT), () => undefined);

    await bus.publish(event());
    expect(other).not.toHaveBeenCalled();
  });

  it('drops a message that does not parse for the channel it arrived on', async () => {
    // Valkey is shared infrastructure. Anything that can reach it can publish.
    const valkey = fakeValkey();
    const bus = createValkeyBus(valkey);
    const topic = topics.project(WORKSPACE, PROJECT);

    const listener = vi.fn();
    await bus.subscribe(topic, listener);

    valkey.deliver(topic, 'not json');
    valkey.deliver(topic, JSON.stringify({ v: 1, id: 'x' }));
    // A well-formed event naming a different workspace's topic. Assembled by
    // hand because `createEvent` refuses to build one — which is the point: the
    // only way this reaches a socket is if something other than our publisher
    // put it on the wire, and that is exactly what the receiving end must
    // assume is possible.
    valkey.deliver(
      topic,
      JSON.stringify({
        ...event(topic),
        workspaceId: OTHER,
        topic: topics.project(OTHER, PROJECT),
      }),
    );

    expect(listener).not.toHaveBeenCalled();
  });

  it('keeps delivering after a listener throws', async () => {
    // One socket in a bad state must not stop the fan-out for the others.
    const valkey = fakeValkey();
    const errors: unknown[] = [];
    const bus = createValkeyBus({ ...valkey, onListenerError: (error) => errors.push(error) });
    const topic = topics.project(WORKSPACE, PROJECT);

    const survivor = vi.fn();
    await bus.subscribe(topic, () => {
      throw new Error('this socket is gone');
    });
    await bus.subscribe(topic, survivor);

    await bus.publish(event(topic));

    expect(survivor).toHaveBeenCalledTimes(1);
    expect(errors).toHaveLength(1);
  });

  it('lets a listener release itself while being called', async () => {
    // A "watch until the first change" listener does exactly this, and mutating
    // the set mid-iteration would skip whoever came after it.
    const valkey = fakeValkey();
    const bus = createValkeyBus(valkey);
    const topic = topics.project(WORKSPACE, PROJECT);

    const after = vi.fn();
    const subscription = await bus.subscribe(topic, () => {
      void subscription.release();
    });
    await bus.subscribe(topic, after);

    await bus.publish(event(topic));
    expect(after).toHaveBeenCalledTimes(1);
  });
});

describe('close', () => {
  it('releases every held topic', async () => {
    const valkey = fakeValkey();
    const bus = createValkeyBus(valkey);

    await bus.subscribe(topics.project(WORKSPACE, PROJECT), () => undefined);
    await bus.subscribe(topics.workspace(WORKSPACE), () => undefined);
    await bus.close();

    expect(bus.size()).toBe(0);
    expect(valkey.subscribed.size).toBe(0);
  });

  it('refuses to publish once closed', async () => {
    const bus = createValkeyBus(fakeValkey());
    await bus.close();
    await expect(bus.publish(event())).rejects.toThrow(/closed/);
  });
});

describe('the in-memory bus', () => {
  it('behaves the same way for the properties that matter', async () => {
    const bus = createInMemoryBus();
    const topic = topics.project(WORKSPACE, PROJECT);

    const seen: number[] = [];
    const subscription = await bus.subscribe(topic, (received) => seen.push(received.seq));
    const elsewhere = vi.fn();
    await bus.subscribe(topics.project(OTHER, PROJECT), elsewhere);

    await bus.publish(event(topic, 5));
    await subscription.release();
    await bus.publish(event(topic, 6));

    expect(seen).toEqual([5]);
    expect(elsewhere).not.toHaveBeenCalled();
    expect(bus.size()).toBe(1);
  });

  it('round-trips through the same parser as the real transport', async () => {
    // Otherwise a payload that cannot survive serialisation passes every test
    // here and fails the moment a second process exists.
    const bus = createInMemoryBus();
    const topic = topics.project(WORKSPACE, PROJECT);

    let received: RealtimeEvent | undefined;
    await bus.subscribe(topic, (value) => {
      received = value;
    });

    await bus.publish(
      createEvent({
        seq: 1,
        workspaceId: WORKSPACE,
        topic,
        type: 'workItem.moved',
        payload: { movedAt: new Date('2026-01-01T00:00:00.000Z') },
      }),
    );

    expect((received?.payload as { movedAt: unknown }).movedAt).toBe('2026-01-01T00:00:00.000Z');
  });
});
