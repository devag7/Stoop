import { describe, expect, it } from 'vitest';

import { createValkeyBus } from './bus.js';
import { type RealtimeEvent, createEvent, topics } from './events.js';
import { type HuddleSignal, createHuddleStore, createSignalRelay } from './huddle.js';
import { createInProcessValkey } from './memory-store.js';
import { createPresenceStore } from './presence.js';

const WORKSPACE = '00000000-0000-0000-0000-0000000000a1';
const CHANNEL = '00000000-0000-0000-0000-0000000000b2';
const DOC = '00000000-0000-0000-0000-0000000000c3';

/** A clock the test moves by hand. */
function clock(start = 1_000_000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

/** Lets `setImmediate` deliveries run. */
const tick = () => new Promise((resolve) => setImmediate(resolve));

describe('commands', () => {
  it('drops a key once its expiry passes, as Valkey does', async () => {
    const time = clock();
    const valkey = createInProcessValkey({ now: time.now });
    await valkey.commands.hset('h', 'a', '1');
    await valkey.commands.pexpire('h', 1_000);

    time.advance(999);
    expect(await valkey.commands.hmget('h', 'a')).toEqual(['1']);
    time.advance(1);
    expect(await valkey.commands.hmget('h', 'a')).toEqual([null]);
    expect(valkey.size()).toBe(0);
  });

  it('refuses an expiry on a key that does not exist', async () => {
    const valkey = createInProcessValkey();
    expect(await valkey.commands.pexpire('nothing', 1_000)).toBe(0);
  });

  it('forgets a collection that becomes empty, and its expiry with it', async () => {
    const time = clock();
    const valkey = createInProcessValkey({ now: time.now });
    await valkey.commands.sadd('s', 'a');
    await valkey.commands.pexpire('s', 10);
    await valkey.commands.srem('s', 'a');
    expect(valkey.size()).toBe(0);

    // A new collection under the same name must not inherit the old expiry.
    await valkey.commands.sadd('s', 'b');
    time.advance(100);
    expect(await valkey.commands.smembers('s')).toEqual(['b']);
  });

  it('ranges and trims a sorted set by score, including infinite bounds', async () => {
    const valkey = createInProcessValkey();
    await valkey.commands.zadd('z', 3, 'c');
    await valkey.commands.zadd('z', 1, 'a');
    await valkey.commands.zadd('z', 2, 'b');
    expect(await valkey.commands.zrangebyscore('z', '-inf', '+inf')).toEqual(['a', 'b', 'c']);
    expect(await valkey.commands.zremrangebyscore('z', '-inf', 2)).toBe(2);
    expect(await valkey.commands.zrangebyscore('z', 0, 10)).toEqual(['c']);
  });

  it('sweeps expired keys nobody touches again, so memory stays bounded', async () => {
    const time = clock();
    const valkey = createInProcessValkey({ now: time.now });
    for (let i = 0; i < 400; i++) {
      await valkey.commands.hset(`dead:${i}`, 'f', 'v');
      await valkey.commands.pexpire(`dead:${i}`, 10);
    }
    time.advance(20);
    // Writes to other keys trigger the periodic sweep.
    for (let i = 0; i < 200; i++) await valkey.commands.sadd('live', String(i));
    expect(valkey.size()).toBe(1);
  });
});

describe('publish and subscribe', () => {
  it('delivers on a later tick, never inside publish', async () => {
    const valkey = createInProcessValkey();
    const heard: string[] = [];
    valkey.subscriber.on('message', (_channel, message) => heard.push(message));
    await valkey.subscriber.subscribe('c');

    await valkey.publisher.publish('c', 'one');
    expect(heard).toEqual([]);
    await tick();
    expect(heard).toEqual(['one']);
  });

  it('delivers nothing on a channel nobody subscribed to, or after unsubscribing', async () => {
    const valkey = createInProcessValkey();
    const heard: string[] = [];
    valkey.subscriber.on('message', (_channel, message) => heard.push(message));

    expect(await valkey.publisher.publish('c', 'early')).toBe(0);
    await valkey.subscriber.subscribe('c');
    await valkey.publisher.publish('c', 'in flight');
    await valkey.subscriber.unsubscribe('c');
    await tick();
    expect(heard).toEqual([]);
  });

  it('stops delivering after close', async () => {
    const valkey = createInProcessValkey();
    const heard: string[] = [];
    valkey.subscriber.on('message', (_channel, message) => heard.push(message));
    await valkey.subscriber.subscribe('c');
    await valkey.close();
    await valkey.publisher.publish('c', 'late');
    await tick();
    expect(heard).toEqual([]);
  });
});

/**
 * The point of the module: the real stores, unchanged, on top of it. If any of
 * these needs a command this does not implement, it fails here rather than in
 * a self-hosted install.
 */
describe('the real stores on top of it', () => {
  it('carries events through the Valkey bus to a subscriber', async () => {
    const valkey = createInProcessValkey();
    const bus = createValkeyBus({ publisher: valkey.publisher, subscriber: valkey.subscriber });
    const topic = topics.document(WORKSPACE, DOC);
    const heard: RealtimeEvent[] = [];
    const subscription = await bus.subscribe(topic, (event) => heard.push(event));

    await bus.publish(
      createEvent({
        seq: 7,
        workspaceId: WORKSPACE,
        topic,
        type: 'document.updated',
        payload: { id: DOC },
      }),
    );
    await tick();
    expect(heard.map((event) => event.seq)).toEqual([7]);

    await subscription.release();
    await bus.close();
  });

  it('keeps presence and lets a silent connection age out', async () => {
    const time = clock();
    const valkey = createInProcessValkey({ now: time.now });
    const presence = createPresenceStore({ client: valkey.commands, ttlMs: 30_000, now: time.now });

    await presence.heartbeat(WORKSPACE, { connectionId: 'c1', userId: 'u1' });
    expect((await presence.list(WORKSPACE)).map((user) => user.userId)).toEqual(['u1']);

    time.advance(31_000);
    expect(await presence.list(WORKSPACE)).toEqual([]);
  });

  it('keeps a huddle roster and relays signals between its members', async () => {
    const valkey = createInProcessValkey();
    const huddles = createHuddleStore({ client: valkey.commands });
    const joined = await huddles.join(WORKSPACE, CHANNEL, { connectionId: 'c1', userId: 'u1' });
    expect(joined.ok).toBe(true);
    expect((await huddles.roster(WORKSPACE, CHANNEL)).map((p) => p.connectionId)).toEqual(['c1']);

    const relay = createSignalRelay({ publisher: valkey.publisher, subscriber: valkey.subscriber });
    const heard: HuddleSignal[] = [];
    const stop = await relay.subscribe(WORKSPACE, (signal) => heard.push(signal));
    await relay.publish({
      workspaceId: WORKSPACE,
      channelId: CHANNEL,
      from: 'c1',
      fromUserId: 'u1',
      kind: 'roster',
      payload: null,
    });
    await tick();
    expect(heard).toHaveLength(1);

    await stop();
    await relay.close();
  });
});
