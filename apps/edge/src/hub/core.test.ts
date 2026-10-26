import { type RealtimeEvent, type ServerFrame, createEvent, topics } from '@sprintwire/realtime';
import { describe, expect, it } from 'vitest';

import { createMemoryKv } from '../memory-kv.js';
import {
  AUTHORIZE_CACHE_MS,
  CLOSE_REVOKED,
  type ConnectionState,
  MAX_TOPICS_PER_SOCKET,
  SIGNAL_RATE_PER_SECOND,
  createHub,
} from './core.js';

const WS = '00000000-0000-4000-8000-0000000000aa';
const OTHER_WS = '00000000-0000-4000-8000-0000000000bb';
const ALICE = '00000000-0000-4000-8000-00000000a11c';
const BOB = '00000000-0000-4000-8000-000000000b0b';
const PROJECT = '11111111-1111-4111-8111-111111111111';
const PUBLIC_CHANNEL = '22222222-2222-4222-8222-222222222222';
const PRIVATE_CHANNEL = '33333333-3333-4333-8333-333333333333';

function setup(options: { visible?: (userId: string, channelId: string) => boolean } = {}) {
  let clock = Date.UTC(2026, 9, 1);
  const sent: { to: string; frame: ServerFrame }[] = [];
  const closed: { id: string; code: number }[] = [];
  const states = new Map<string, ConnectionState>();
  const subs = new Map<string, Set<string>>();
  const authorizeCalls: string[] = [];

  const hub = createHub({
    workspaceId: WS,
    kv: createMemoryKv(() => clock),
    now: () => clock,
    iceServers: async () => [{ urls: 'stun:stun.example:3478' }],
    authorize: async ({ userId, channelId }) => {
      authorizeCalls.push(`${userId}:${channelId}`);
      return options.visible ? options.visible(userId, channelId) : channelId !== PRIVATE_CHANNEL;
    },
    sockets: {
      send: (to, frame) => sent.push({ to, frame }),
      close: (id, code) => closed.push({ id, code }),
    },
    connections: {
      get: (id) => states.get(id) ?? null,
      put: (state) => states.set(state.id, state),
      delete: (id) => states.delete(id),
      all: () => [...states.values()],
    },
    subscriptions: {
      add: (conn, topic) => {
        const set = subs.get(conn) ?? new Set();
        set.add(topic);
        subs.set(conn, set);
      },
      remove: (conn, topic) => subs.get(conn)?.delete(topic),
      removeAll: (conn) => subs.delete(conn),
      has: (conn, topic) => subs.get(conn)?.has(topic) ?? false,
      count: (conn) => subs.get(conn)?.size ?? 0,
      holders: (topic) => [...subs].filter(([, set]) => set.has(topic)).map(([conn]) => conn),
    },
  });

  const framesTo = (id: string) => sent.filter((s) => s.to === id).map((s) => s.frame);
  const last = (id: string) => framesTo(id).at(-1);
  const send = (id: string, frame: unknown) => hub.frame(id, JSON.stringify(frame));
  const open = (id: string, userId: string) => hub.open({ id, userId, sessionId: `s-${id}` });

  return {
    hub,
    sent,
    closed,
    subs,
    authorizeCalls,
    framesTo,
    last,
    send,
    open,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

function event(topic: string, type = 'workItem.updated', payload: unknown = {}): RealtimeEvent {
  return createEvent({ workspaceId: WS, topic: topic as never, type, seq: 1, payload });
}

describe('opening', () => {
  it('says ready with the connection, the user and the ICE servers', async () => {
    const t = setup();
    await t.open('a1', ALICE);
    expect(t.last('a1')).toEqual({
      t: 'ready',
      connectionId: 'a1',
      userId: ALICE,
      iceServers: [{ urls: 'stun:stun.example:3478' }],
    });
  });
});

describe('subscribing', () => {
  it('acks a workspace topic and delivers its events', async () => {
    const t = setup();
    await t.open('a1', ALICE);
    await t.send('a1', { t: 'subscribe', id: 'r1', topic: topics.project(WS, PROJECT) });
    expect(t.last('a1')).toEqual({ t: 'ack', id: 'r1', topic: topics.project(WS, PROJECT) });

    const change = event(topics.project(WS, PROJECT));
    await t.hub.publish([change]);
    expect(t.last('a1')).toEqual({ t: 'event', event: change });
  });

  it('refuses another workspace, the membership topic and other people’s user topics', async () => {
    const t = setup();
    await t.open('a1', ALICE);
    for (const topic of [
      topics.project(OTHER_WS, PROJECT),
      topics.membership(WS),
      topics.user(WS, BOB),
    ]) {
      await t.send('a1', { t: 'subscribe', id: 'x', topic });
      expect(t.last('a1')).toMatchObject({ t: 'error', id: 'x', code: 'forbidden' });
    }
    await t.send('a1', { t: 'subscribe', topic: topics.user(WS, ALICE) });
    expect(t.last('a1')).toMatchObject({ t: 'ack' });
  });

  it('asks the app about channels, and caches the answer for a minute', async () => {
    const t = setup();
    await t.open('a1', ALICE);
    await t.send('a1', { t: 'subscribe', topic: topics.channel(WS, PRIVATE_CHANNEL) });
    expect(t.last('a1')).toMatchObject({ t: 'error', code: 'forbidden' });
    await t.send('a1', { t: 'subscribe', topic: topics.channel(WS, PUBLIC_CHANNEL) });
    await t.send('a1', { t: 'unsubscribe', topic: topics.channel(WS, PUBLIC_CHANNEL) });
    await t.send('a1', { t: 'subscribe', topic: topics.channel(WS, PUBLIC_CHANNEL) });
    expect(t.authorizeCalls.filter((c) => c.endsWith(PUBLIC_CHANNEL))).toHaveLength(1);

    t.advance(AUTHORIZE_CACHE_MS);
    await t.send('a1', { t: 'unsubscribe', topic: topics.channel(WS, PUBLIC_CHANNEL) });
    await t.send('a1', { t: 'subscribe', topic: topics.channel(WS, PUBLIC_CHANNEL) });
    expect(t.authorizeCalls.filter((c) => c.endsWith(PUBLIC_CHANNEL))).toHaveLength(2);
  });

  it('forgets a channel decision when the channel’s membership changes', async () => {
    let visible = false;
    const t = setup({ visible: () => visible });
    await t.open('a1', ALICE);
    await t.send('a1', { t: 'subscribe', topic: topics.channel(WS, PRIVATE_CHANNEL) });
    expect(t.last('a1')).toMatchObject({ code: 'forbidden' });

    visible = true;
    await t.hub.publish([event(topics.channel(WS, PRIVATE_CHANNEL), 'channel.memberJoined')]);
    await t.send('a1', { t: 'subscribe', topic: topics.channel(WS, PRIVATE_CHANNEL) });
    expect(t.last('a1')).toMatchObject({ t: 'ack' });
  });

  it('fails closed when the app cannot be reached, without caching the failure', async () => {
    let calls = 0;
    const t = setup({
      visible: () => {
        calls += 1;
        if (calls === 1) throw new Error('app down');
        return true;
      },
    });
    await t.open('a1', ALICE);
    await t.send('a1', { t: 'subscribe', topic: topics.channel(WS, PUBLIC_CHANNEL) });
    expect(t.last('a1')).toMatchObject({ code: 'forbidden' });
    await t.send('a1', { t: 'subscribe', topic: topics.channel(WS, PUBLIC_CHANNEL) });
    expect(t.last('a1')).toMatchObject({ t: 'ack' });
  });

  it('holds at most 200 topics', async () => {
    const t = setup();
    await t.open('a1', ALICE);
    for (let i = 0; i < MAX_TOPICS_PER_SOCKET; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      await t.send('a1', { t: 'subscribe', topic: topics.project(WS, id) });
    }
    await t.send('a1', { t: 'subscribe', topic: topics.workspace(WS) });
    expect(t.last('a1')).toMatchObject({ t: 'error', code: 'too_many_topics' });
  });

  it('rejects junk frames and answers pings', async () => {
    const t = setup();
    await t.open('a1', ALICE);
    await t.hub.frame('a1', 'not json');
    expect(t.last('a1')).toMatchObject({ t: 'error', code: 'bad_frame' });
    await t.send('a1', { t: 'ping', id: 'p' });
    expect(t.last('a1')).toEqual({ t: 'pong', id: 'p' });
  });
});

describe('presence and signals', () => {
  it('broadcasts who is here to everyone in the workspace', async () => {
    const t = setup();
    await t.open('a1', ALICE);
    await t.open('b1', BOB);
    await t.send('a1', {
      t: 'presence',
      workspaceId: WS,
      location: { surface: 'board', id: PROJECT },
    });
    expect(t.last('b1')).toMatchObject({
      t: 'presence',
      workspaceId: WS,
      users: [{ userId: ALICE, connections: 1, locations: [{ surface: 'board', id: PROJECT }] }],
    });
  });

  it('drops a connection from presence when it closes', async () => {
    const t = setup();
    await t.open('a1', ALICE);
    await t.open('b1', BOB);
    await t.send('a1', { t: 'presence', workspaceId: WS });
    await t.hub.close('a1');
    expect(t.last('b1')).toEqual({ t: 'presence', workspaceId: WS, users: [] });
  });

  it('relays a cursor to others watching the topic, not back to the sender', async () => {
    const t = setup();
    const topic = topics.project(WS, PROJECT);
    await t.open('a1', ALICE);
    await t.open('b1', BOB);
    await t.open('b2', BOB);
    await t.send('a1', { t: 'subscribe', topic });
    await t.send('b1', { t: 'subscribe', topic });
    const before = t.sent.length;
    await t.send('a1', { t: 'signal', topic, kind: 'cursor', detail: { x: 0.5 } });
    const relayed = t.sent.slice(before);
    expect(relayed).toEqual([
      {
        to: 'b1',
        frame: {
          t: 'signal',
          topic,
          kind: 'cursor',
          userId: ALICE,
          connectionId: 'a1',
          detail: { x: 0.5 },
        },
      },
    ]);
  });

  it('refuses a signal on a topic the sender does not hold, and rate-limits', async () => {
    const t = setup();
    const topic = topics.project(WS, PROJECT);
    await t.open('a1', ALICE);
    await t.send('a1', { t: 'signal', topic, kind: 'typing' });
    expect(t.last('a1')).toMatchObject({ code: 'forbidden' });
    await t.send('a1', { t: 'subscribe', topic });
    for (let i = 0; i < SIGNAL_RATE_PER_SECOND; i++)
      await t.send('a1', { t: 'signal', topic, kind: 'typing' });
    await t.send('a1', { t: 'signal', topic, kind: 'typing' });
    expect(t.last('a1')).toMatchObject({ code: 'rate_limited' });
    t.advance(1_000);
    const before = t.sent.length;
    await t.send('a1', { t: 'signal', topic, kind: 'typing' });
    expect(t.sent.length).toBe(before);
  });
});

describe('huddles', () => {
  const channelTopic = topics.channel(WS, PUBLIC_CHANNEL);
  const join = { t: 'huddle', action: 'join', workspaceId: WS, channelId: PUBLIC_CHANNEL };

  it('pushes the roster to everyone watching the channel, and relays WebRTC between participants', async () => {
    const t = setup();
    await t.open('a1', ALICE);
    await t.open('b1', BOB);
    await t.open('watcher', BOB);
    await t.send('watcher', { t: 'subscribe', topic: channelTopic });
    await t.send('a1', join);
    await t.send('b1', join);

    const roster = t.last('watcher');
    expect(roster).toMatchObject({ t: 'huddle', channelId: PUBLIC_CHANNEL });
    expect(
      (roster as { participants: { userId: string }[] }).participants.map((p) => p.userId),
    ).toEqual([ALICE, BOB]);

    await t.send('a1', {
      t: 'rtc',
      workspaceId: WS,
      channelId: PUBLIC_CHANNEL,
      to: 'b1',
      kind: 'offer',
      payload: { sdp: 'v=0' },
    });
    expect(t.last('b1')).toEqual({
      t: 'rtc',
      workspaceId: WS,
      channelId: PUBLIC_CHANNEL,
      from: 'a1',
      fromUserId: ALICE,
      kind: 'offer',
      payload: { sdp: 'v=0' },
    });
    expect(t.framesTo('watcher').some((f) => f.t === 'rtc')).toBe(false);

    // Addressed to a connection that is watching but not in the call: dropped.
    await t.send('a1', {
      t: 'rtc',
      workspaceId: WS,
      channelId: PUBLIC_CHANNEL,
      to: 'watcher',
      kind: 'candidate',
      payload: {},
    });
    // And a leaving participant's goodbye reaches the call, not the watchers.
    await t.send('a1', {
      t: 'huddle',
      action: 'leave',
      workspaceId: WS,
      channelId: PUBLIC_CHANNEL,
    });
    expect(t.framesTo('b1')).toContainEqual(expect.objectContaining({ t: 'rtc', kind: 'left' }));
    expect(t.framesTo('watcher').some((f) => f.t === 'rtc')).toBe(false);
  });

  it('refuses rtc from a connection not in the huddle, and huddles in invisible channels', async () => {
    const t = setup();
    await t.open('a1', ALICE);
    await t.send('a1', {
      t: 'rtc',
      workspaceId: WS,
      channelId: PUBLIC_CHANNEL,
      to: 'x',
      kind: 'offer',
      payload: {},
    });
    expect(t.last('a1')).toMatchObject({ code: 'forbidden' });
    await t.send('a1', { ...join, id: 'j', channelId: PRIVATE_CHANNEL });
    expect(t.last('a1')).toMatchObject({ id: 'j', code: 'forbidden' });
  });

  it('caps a huddle at six people', async () => {
    const t = setup();
    for (let i = 0; i < 6; i++) {
      const user = `00000000-0000-4000-8000-00000000000${i}`;
      await t.open(`c${i}`, user);
      await t.send(`c${i}`, join);
    }
    await t.open('late', BOB);
    await t.send('late', { ...join, id: 'j' });
    expect(t.last('late')).toMatchObject({ id: 'j', code: 'huddle_full' });
  });

  it('takes a closing socket out of its huddle and tells the others', async () => {
    const t = setup();
    await t.open('a1', ALICE);
    await t.open('b1', BOB);
    await t.send('a1', join);
    await t.send('b1', join);
    await t.hub.close('a1');
    const frames = t.framesTo('b1');
    expect(frames).toContainEqual(expect.objectContaining({ t: 'rtc', kind: 'left', from: 'a1' }));
    const roster = frames.filter((f) => f.t === 'huddle').at(-1) as { participants: unknown[] };
    expect(roster.participants).toHaveLength(1);
  });
});

describe('revocation', () => {
  it('tells the removed person, drops their sockets, and leaves everyone else alone', async () => {
    const t = setup();
    await t.open('a1', ALICE);
    await t.open('b1', BOB);
    await t.send('a1', { t: 'subscribe', topic: topics.workspace(WS) });
    await t.send('b1', { t: 'subscribe', topic: topics.workspace(WS) });

    await t.hub.publish([
      event(topics.membership(WS), 'workspace.memberRemoved', { userId: ALICE }),
    ]);
    expect(t.framesTo('a1')).toContainEqual({ t: 'revoked', workspaceId: WS });
    expect(t.closed).toEqual([{ id: 'a1', code: CLOSE_REVOKED }]);
    expect(t.subs.has('a1')).toBe(false);

    const change = event(topics.workspace(WS));
    await t.hub.publish([change]);
    expect(t.last('b1')).toEqual({ t: 'event', event: change });
  });

  it('ignores events for another workspace', async () => {
    const t = setup();
    await t.open('a1', ALICE);
    await t.send('a1', { t: 'subscribe', topic: topics.workspace(WS) });
    const before = t.sent.length;
    await t.hub.publish([
      createEvent({
        workspaceId: OTHER_WS,
        topic: topics.workspace(OTHER_WS),
        type: 'workItem.updated',
        seq: 1,
        payload: {},
      }),
    ]);
    expect(t.sent.length).toBe(before);
  });
});
