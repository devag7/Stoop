import { describe, expect, it } from 'vitest';

import { REALTIME_VERSION, createEvent, parseTopic, readEvent, topics } from './events.js';

const WORKSPACE = '00000000-0000-0000-0000-000000000ff1';
const OTHER_WORKSPACE = '00000000-0000-0000-0000-000000000ff9';
const PROJECT = '11111111-1111-4111-8111-111111111111';

/**
 * The properties here are tenancy properties, not formatting ones.
 *
 * The gateway decides whether a socket may receive a message by reading its
 * channel. Everything below protects that decision: a channel always names a
 * workspace, an unreadable channel is refused rather than guessed at, and an
 * event can never travel on a channel belonging to someone else.
 */

describe('topics', () => {
  it('names the workspace before anything else', () => {
    expect(topics.project(WORKSPACE, PROJECT)).toBe(
      `sw:${REALTIME_VERSION}:${WORKSPACE}:project:${PROJECT}`,
    );
    expect(topics.workspace(WORKSPACE)).toBe(`sw:${REALTIME_VERSION}:${WORKSPACE}:workspace`);
  });

  it('round-trips every scope', () => {
    const cases = [
      [topics.workspace(WORKSPACE), { workspaceId: WORKSPACE, scope: 'workspace' }],
      [topics.membership(WORKSPACE), { workspaceId: WORKSPACE, scope: 'membership' }],
      [
        topics.project(WORKSPACE, PROJECT),
        { workspaceId: WORKSPACE, scope: 'project', id: PROJECT },
      ],
      [topics.workItem(WORKSPACE, 'w1'), { workspaceId: WORKSPACE, scope: 'workItem', id: 'w1' }],
      [topics.document(WORKSPACE, 'd1'), { workspaceId: WORKSPACE, scope: 'document', id: 'd1' }],
      [topics.user(WORKSPACE, 'u1'), { workspaceId: WORKSPACE, scope: 'user', id: 'u1' }],
      [topics.channel(WORKSPACE, 'c1'), { workspaceId: WORKSPACE, scope: 'channel', id: 'c1' }],
    ] as const;

    for (const [channel, expected] of cases) {
      expect(parseTopic(channel), channel).toEqual(expected);
    }
  });

  it('refuses a channel it cannot attribute to a workspace', () => {
    // Anything that can reach Valkey can publish to it. A parser that shrugged
    // at one of these is the single place a message with no provable tenant
    // gets delivered anyway.
    for (const channel of [
      '',
      'sw',
      'sw:1',
      `sw:1:${WORKSPACE}`,
      `sw:1::project:${PROJECT}`,
      `sw:1:${WORKSPACE}:nonsense`,
      `sw:1:${WORKSPACE}:project:${PROJECT}:extra`,
      `other:1:${WORKSPACE}:workspace`,
    ]) {
      expect(parseTopic(channel), channel).toBeNull();
    }
  });

  it('refuses a scope whose id is missing or unexpected', () => {
    // `project` addresses one thing and `workspace` addresses all of them.
    // Confusing the two is how a board subscription becomes a firehose.
    expect(parseTopic(`sw:1:${WORKSPACE}:project`)).toBeNull();
    // A channel addresses one conversation, so a bare `channel` names nothing.
    expect(parseTopic(`sw:1:${WORKSPACE}:channel`)).toBeNull();
    expect(parseTopic(`sw:1:${WORKSPACE}:workspace:${PROJECT}`)).toBeNull();
  });

  it('refuses a channel from a different envelope version', () => {
    // Two app versions against one Valkey during a rolling upgrade. Not seeing
    // each other is the desired outcome, not a bug.
    expect(parseTopic(`sw:${REALTIME_VERSION + 1}:${WORKSPACE}:workspace`)).toBeNull();
  });

  it('refuses to build an event whose type could never be delivered', () => {
    // `readEvent` drops a malformed type by returning null, `publish` treats
    // null as nothing to deliver, and `publishAll` swallows failures by design.
    // Without this guard the mistake is silent three times over and surfaces
    // only as an event that never arrives.
    expect(() =>
      createEvent({
        seq: 1,
        workspaceId: WORKSPACE,
        topic: topics.channel(WORKSPACE, 'c1'),
        type: 'channel.member_left',
        payload: {},
      }),
    ).toThrow(/not an event type/);

    expect(() =>
      createEvent({
        seq: 1,
        workspaceId: WORKSPACE,
        topic: topics.channel(WORKSPACE, 'c1'),
        type: 'channel.memberLeft',
        payload: {},
      }),
    ).not.toThrow();
  });
});

describe('createEvent', () => {
  const base = {
    seq: 7,
    workspaceId: WORKSPACE,
    type: 'workItem.moved',
    payload: { id: 'w1' },
  };

  it('fills in the envelope', () => {
    const event = createEvent({ ...base, topic: topics.project(WORKSPACE, PROJECT) });

    expect(event).toMatchObject({ v: REALTIME_VERSION, seq: 7, type: 'workItem.moved' });
    expect(event.id).toBeTruthy();
    expect(Date.parse(event.at)).not.toBeNaN();
  });

  it('refuses to publish a change on another workspace’s topic', () => {
    // The gateway authorises by channel, so this would be delivered. It can
    // only happen by mistake — and the mistake is a cross-tenant leak.
    expect(() =>
      createEvent({ ...base, topic: topics.project(OTHER_WORKSPACE, PROJECT) }),
    ).toThrowError(/refusing to publish/);
  });

  it('refuses a topic that was not built by `topics`', () => {
    expect(() => createEvent({ ...base, topic: `project:${PROJECT}` as never })).toThrowError(
      /is not a topic/,
    );
  });
});

describe('readEvent', () => {
  const topic = topics.project(WORKSPACE, PROJECT);
  const event = createEvent({
    seq: 3,
    workspaceId: WORKSPACE,
    topic,
    type: 'workItem.created',
    payload: { id: 'w1' },
  });

  it('accepts an event on the channel it names', () => {
    expect(readEvent(topic, JSON.stringify(event))).toMatchObject({ seq: 3 });
  });

  it('drops an event delivered on a channel it does not name', () => {
    // The shape a mis-routed or forged delivery takes. The payload may be
    // perfectly valid; it is the mismatch that makes it undeliverable.
    const elsewhere = topics.project(OTHER_WORKSPACE, PROJECT);
    expect(readEvent(elsewhere, JSON.stringify(event))).toBeNull();
  });

  it('drops an event whose workspace disagrees with its topic', () => {
    const forged = { ...event, workspaceId: OTHER_WORKSPACE };
    expect(readEvent(topic, JSON.stringify(forged))).toBeNull();
  });

  it('drops malformed and truncated messages without throwing', () => {
    for (const raw of ['', 'null', '{', '{"v":1}', JSON.stringify({ ...event, seq: -1 })]) {
      expect(readEvent(topic, raw), raw).toBeNull();
    }
  });

  it('drops an event from a future envelope version', () => {
    expect(readEvent(topic, JSON.stringify({ ...event, v: REALTIME_VERSION + 1 }))).toBeNull();
  });

  it('rejects an event type that is not entity-first', () => {
    // Clients switch on this. `moved` alone says nothing about what moved.
    expect(readEvent(topic, JSON.stringify({ ...event, type: 'moved' }))).toBeNull();
  });
});
