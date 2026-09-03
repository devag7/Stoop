import { type RealtimeEvent, createInMemoryBus, topics } from '@sprintwire/realtime';
import { describe, expect, it } from 'vitest';

import { USER_ID, WORKSPACE_ID, createFakeDb, fakeContext, uuid } from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { messageRouter } from './message.js';

/**
 * Messages.
 *
 * The access question is never "can this caller reach the row" — row-level
 * security scopes to the workspace and the answer is always yes for a
 * colleague. It is "is this caller in the conversation", and only the channel
 * can answer that. So the assertion worth repeating here is that every path
 * into a message goes through the channel first.
 */

const CHANNEL_ID = uuid(70);
const THREAD_ID = uuid(71);
const MESSAGE_ID = uuid(72);
const OTHER_USER = uuid(73);
const MEMBER_ROW = uuid(74);

function channelRow(over: Record<string, unknown> = {}) {
  return {
    id: CHANNEL_ID,
    type: 'public',
    name: 'Engineering',
    slug: 'engineering',
    topic: null,
    description: null,
    projectId: null,
    isDefault: false,
    lastMessageAt: null,
    messageCount: 0,
    archivedAt: null,
    createdAt: new Date('2026-01-01'),
    ...over,
  };
}

function messageRow(over: Record<string, unknown> = {}) {
  return {
    id: MESSAGE_ID,
    threadId: THREAD_ID,
    channelId: CHANNEL_ID,
    kind: 'user',
    authorId: USER_ID,
    body: 'ship it',
    bodyRich: null,
    mentions: [],
    metadata: null,
    editedAt: null,
    pinnedAt: null,
    replyCount: 0,
    createdAt: new Date('2026-01-02'),
    ...over,
  };
}

/** What `readVisibleMessage` selects — narrower than a full row. */
function messageRef(over: Record<string, unknown> = {}) {
  return {
    id: MESSAGE_ID,
    threadId: THREAD_ID,
    channelId: CHANNEL_ID,
    authorId: USER_ID,
    ...over,
  };
}

function makeCaller(options: Parameters<typeof createFakeDb>[0] = {}) {
  const fake = createFakeDb(options);
  const bus = createInMemoryBus();
  const announced: RealtimeEvent[] = [];
  return {
    ...fake,
    announced,
    async watchChannel() {
      await bus.subscribe(topics.channel(WORKSPACE_ID, CHANNEL_ID), (e) => announced.push(e));
    },
    async watchUser(userId: string) {
      await bus.subscribe(topics.user(WORKSPACE_ID, userId), (e) => announced.push(e));
    },
    caller: createCallerFactory(messageRouter)(fakeContext(fake.db, { bus })),
  };
}

describe('reading a conversation', () => {
  it('refuses a channel the caller cannot see', async () => {
    const harness = makeCaller({ replies: [[]] });
    await expect(harness.caller.list({ channelId: CHANNEL_ID })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    // The messages query must never run for a channel that was not visible.
    expect(harness.ops).toHaveLength(1);
  });

  it('proves the channel before reading the timeline', async () => {
    const harness = makeCaller({
      replies: [
        [channelRow()],
        [{ id: THREAD_ID }],
        [messageRow({ authorName: 'Ada', authorImage: null })],
      ],
    });
    const result = await harness.caller.list({ channelId: CHANNEL_ID });

    expect(harness.ops[0]?.table).toBe('channels');
    expect(harness.ops[0]?.where).toContain('channel_members');
    expect(result.threadId).toBe(THREAD_ID);
  });

  it('refuses both a channel and a thread at once', async () => {
    const harness = makeCaller({ replies: [] });
    await expect(
      harness.caller.list({ channelId: CHANNEL_ID, threadId: THREAD_ID }),
    ).rejects.toThrow();
  });
});

describe('sending', () => {
  it('refuses to post in a channel the caller has not joined', async () => {
    // Visible is not the same as joined. A public channel is readable by the
    // whole workspace; speaking in it is joining it.
    const harness = makeCaller({
      replies: [[channelRow()], [{ id: THREAD_ID }], []],
    });
    await expect(
      harness.caller.send({ channelId: CHANNEL_ID, body: 'hello' }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('writes the message, bumps the counters and announces it', async () => {
    const harness = makeCaller({
      replies: [
        [channelRow()], // visibility
        [{ id: THREAD_ID }], // timeline thread
        [{ id: MEMBER_ROW }], // membership
        [messageRow()], // insert
        [], // thread counters
        [], // channel counters
      ],
    });
    await harness.watchChannel();

    await expect(
      harness.caller.send({ channelId: CHANNEL_ID, body: 'ship it' }),
    ).resolves.toMatchObject({ id: MESSAGE_ID });

    const updates = harness.ops.filter((op) => op.kind === 'update').map((op) => op.table);
    // Counters live on the row because a channel list orders by last activity,
    // and ordering by a subquery over every message is the query that stops
    // working at the size where it matters.
    expect(updates).toContain('threads');
    expect(updates).toContain('channels');
    expect(harness.announced[0]).toMatchObject({ type: 'message.created' });
  });

  it('turns a user mention into a notification on that person’s own stream', async () => {
    const harness = makeCaller({
      replies: [
        [channelRow()],
        [{ id: THREAD_ID }],
        [{ id: MEMBER_ROW }],
        [messageRow()],
        [],
        [],
        [], // notification insert
      ],
    });
    await harness.watchUser(OTHER_USER);

    await harness.caller.send({
      channelId: CHANNEL_ID,
      body: 'ready for review',
      mentions: [{ type: 'user', id: OTHER_USER }],
    });

    expect(harness.ops.some((op) => op.table === 'notifications')).toBe(true);
    expect(harness.announced[0]).toMatchObject({ type: 'notification.created' });
  });

  it('does not notify the author for mentioning themselves', async () => {
    const harness = makeCaller({
      replies: [[channelRow()], [{ id: THREAD_ID }], [{ id: MEMBER_ROW }], [messageRow()], [], []],
    });
    await harness.caller.send({
      channelId: CHANNEL_ID,
      body: 'note to self',
      mentions: [{ type: 'user', id: USER_ID }],
    });
    expect(harness.ops.some((op) => op.table === 'notifications')).toBe(false);
  });
});

describe('editing', () => {
  it('refuses to edit someone else’s message at any role', async () => {
    // Deleting someone's message is moderation. Rewriting one is putting words
    // in their mouth, and no role gets that.
    const harness = makeCaller({
      replies: [[messageRef({ authorId: OTHER_USER })], [channelRow()]],
      role: 'owner',
    });
    await expect(harness.caller.edit({ id: MESSAGE_ID, body: 'different' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('stamps editedAt on your own', async () => {
    const harness = makeCaller({
      replies: [[messageRef()], [channelRow()], [messageRow({ editedAt: new Date() })]],
    });
    await harness.watchChannel();

    await harness.caller.edit({ id: MESSAGE_ID, body: 'ship it now' });
    expect(harness.announced[0]).toMatchObject({ type: 'message.edited' });
  });
});

describe('deleting', () => {
  it('lets an author delete their own', async () => {
    const harness = makeCaller({ replies: [[messageRef()], [channelRow()], []] });
    await harness.watchChannel();

    await expect(harness.caller.remove({ id: MESSAGE_ID })).resolves.toEqual({
      id: MESSAGE_ID,
      deleted: true,
    });
    // Soft, so a tombstone keeps its place in the conversation.
    expect(harness.ops.at(-1)?.kind).toBe('update');
    expect(harness.announced[0]).toMatchObject({ type: 'message.deleted' });
  });

  it('refuses someone else’s without message:delete_any', async () => {
    const harness = makeCaller({
      replies: [[messageRef({ authorId: OTHER_USER })], [channelRow()]],
      role: 'member',
    });
    await expect(harness.caller.remove({ id: MESSAGE_ID })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('allows an admin to moderate', async () => {
    const harness = makeCaller({
      replies: [[messageRef({ authorId: OTHER_USER })], [channelRow()], []],
      role: 'admin',
    });
    await expect(harness.caller.remove({ id: MESSAGE_ID })).resolves.toMatchObject({
      deleted: true,
    });
  });
});

describe('reactions', () => {
  it('adds one that is not there', async () => {
    const harness = makeCaller({ replies: [[messageRef()], [channelRow()], [], []] });
    await harness.watchChannel();

    await expect(
      harness.caller.react({ id: MESSAGE_ID, emoji: 'thumbsup' }),
    ).resolves.toMatchObject({ added: true });
    expect(harness.announced[0]).toMatchObject({ type: 'message.reacted' });
  });

  it('removes one that is', async () => {
    // A toggle rather than two verbs: the UI has one affordance, and separate
    // add and remove would let a double click hit the unique index.
    const harness = makeCaller({
      replies: [[messageRef()], [channelRow()], [{ id: uuid(75) }], []],
    });
    await expect(
      harness.caller.react({ id: MESSAGE_ID, emoji: 'thumbsup' }),
    ).resolves.toMatchObject({ added: false });
    expect(harness.ops.at(-1)?.kind).toBe('delete');
  });

  it('refuses something that is not a shortcode', async () => {
    const harness = makeCaller({ replies: [] });
    await expect(harness.caller.react({ id: MESSAGE_ID, emoji: '👍' })).rejects.toThrow();
  });
});

describe('read state', () => {
  it('marks only the caller’s own membership row', async () => {
    const harness = makeCaller({ replies: [[channelRow()], [{ id: MEMBER_ROW }]] });
    await harness.caller.markRead({ channelId: CHANNEL_ID });

    const update = harness.ops.at(-1);
    expect(update?.table).toBe('channel_members');
    expect(update?.params).toContain(USER_ID);
  });
});
