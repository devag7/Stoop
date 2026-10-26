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
const TEAM_ID = uuid(78);
const MEMBER_ROW = uuid(74);
const WORK_ITEM_ID = uuid(76);
const PROJECT_ID = uuid(77);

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
    createdAt: new Date('2026-03-01T10:00:00.000Z'),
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
        [], // linked work items, for the chips
        [], // reactions
        [], // attachments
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
        [], // nobody has silenced this channel
        [], // notification insert
        [], // do-not-disturb state for the recipients
        [], // unread mention count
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

  it('counts the mention against the badge, for the person named', async () => {
    // `unread_mention_count` was zeroed by `markRead` and incremented by
    // nothing, so it sat at 0 forever and the badge it exists for could never
    // appear. Counted rather than derived: "three people said your name" is
    // not recoverable from a pair of timestamps.
    const harness = makeCaller({
      replies: [
        [channelRow()],
        [{ id: THREAD_ID }],
        [{ id: MEMBER_ROW }],
        [messageRow()],
        [],
        [],
        [], // nobody has silenced this channel
        [],
        [], // do-not-disturb state for the recipients
        [],
      ],
    });

    await harness.caller.send({
      channelId: CHANNEL_ID,
      body: 'ready for review',
      mentions: [{ type: 'user', id: OTHER_USER }],
    });

    const bump = harness.ops.find((op) => op.kind === 'update' && op.table === 'channel_members');
    expect(bump?.params).toContain(OTHER_USER);
    expect(JSON.stringify(bump?.set)).toContain('unread_mention_count');
  });

  it('reaches the whole channel for @channel, which used to notify nobody', async () => {
    // `everyone` and `channel` have been in the mention vocabulary since the
    // schema was written, and only `type === 'user'` was ever read — so
    // `@channel` validated, stored, rendered, and told no one.
    const harness = makeCaller({
      replies: [
        [channelRow()],
        [{ id: THREAD_ID }],
        [{ id: MEMBER_ROW }],
        [messageRow()],
        [],
        [],
        [{ userId: OTHER_USER }], // the channel's live, unmuted members
        [], // nobody has silenced this channel
        [],
        [], // do-not-disturb state for the recipients
        [],
      ],
    });

    await harness.caller.send({
      channelId: CHANNEL_ID,
      body: 'deploying in ten',
      mentions: [{ type: 'channel' }],
    });

    expect(harness.ops.some((op) => op.table === 'notifications')).toBe(true);
  });

  it('notifies a team’s members when the team is named', async () => {
    // `team` has been in the mention vocabulary since the schema was written
    // and reached nobody — the same way `@channel` did before it.
    const harness = makeCaller({
      replies: [
        [channelRow()],
        [{ id: THREAD_ID }],
        [{ id: MEMBER_ROW }],
        [messageRow()],
        [],
        [],
        [{ userId: OTHER_USER }], // who is in the team
        [{ type: 'public' }], // the channel everyone can already see
        [], // nobody has silenced this channel
        [], // notification insert
        [], // do-not-disturb
        [], // badge
      ],
    });

    await harness.caller.send({
      channelId: CHANNEL_ID,
      body: 'design, this needs a look',
      mentions: [{ type: 'team', id: TEAM_ID }],
    });

    expect(harness.ops.some((op) => op.table === 'notifications')).toBe(true);
  });

  it('leaves out the half of a team that cannot see a private channel', async () => {
    // Naming a team in a private channel must not tell the people who are not
    // in it that the conversation exists. Silently not notifying them is the
    // correct outcome; the alternative is the leak.
    const harness = makeCaller({
      replies: [
        [channelRow({ type: 'private' })],
        [{ id: THREAD_ID }],
        [{ id: MEMBER_ROW }],
        [messageRow()],
        [],
        [],
        [{ userId: OTHER_USER }], // in the team
        [{ type: 'private' }],
        [], // …and not in the channel
      ],
    });

    await harness.caller.send({
      channelId: CHANNEL_ID,
      body: 'design, this needs a look',
      mentions: [{ type: 'team', id: TEAM_ID }],
    });

    expect(harness.ops.some((op) => op.table === 'notifications')).toBe(false);
  });

  it('lets "notify me about nothing" stop even a direct mention', async () => {
    // The setting people set on the channel where somebody will type their
    // name. A version of it that let a direct mention through would be a
    // setting that does not do what its own label says.
    const harness = makeCaller({
      replies: [
        [channelRow()],
        [{ id: THREAD_ID }],
        [{ id: MEMBER_ROW }],
        [messageRow()],
        [],
        [],
        [{ userId: OTHER_USER }], // they asked for nothing from this channel
      ],
    });
    await harness.watchUser(OTHER_USER);

    await harness.caller.send({
      channelId: CHANNEL_ID,
      body: 'ready for review',
      mentions: [{ type: 'user', id: OTHER_USER }],
    });

    // No notification row, and no badge increment either — a badge for a
    // notification that was never written is a number nothing can clear.
    expect(harness.ops.some((op) => op.table === 'notifications')).toBe(false);
    expect(harness.ops.some((op) => op.kind === 'update' && op.table === 'channel_members')).toBe(
      false,
    );
  });

  it('holds the push for somebody in do not disturb, but writes the row anyway', async () => {
    // The distinction the whole feature turns on. Dropping the notification
    // would make "do not disturb" mean "lose my mentions"; only the live
    // interruption is deferred, and the inbox has it waiting afterwards.
    const harness = makeCaller({
      replies: [
        [channelRow()],
        [{ id: THREAD_ID }],
        [{ id: MEMBER_ROW }],
        [messageRow()],
        [],
        [],
        [], // nobody has silenced this channel
        [], // notification insert
        [{ userId: OTHER_USER, dndUntil: new Date(Date.now() + 3_600_000) }],
        [], // unread mention count
      ],
    });
    await harness.watchUser(OTHER_USER);

    await harness.caller.send({
      channelId: CHANNEL_ID,
      body: 'ready for review',
      mentions: [{ type: 'user', id: OTHER_USER }],
    });

    expect(harness.ops.some((op) => op.table === 'notifications')).toBe(true);
    expect(harness.announced.some((event) => event.type === 'notification.created')).toBe(false);
  });

  it('pushes once a pause has expired', async () => {
    const harness = makeCaller({
      replies: [
        [channelRow()],
        [{ id: THREAD_ID }],
        [{ id: MEMBER_ROW }],
        [messageRow()],
        [],
        [],
        [], // nobody has silenced this channel
        [],
        [{ userId: OTHER_USER, dndUntil: new Date(Date.now() - 1_000) }],
        [],
      ],
    });
    await harness.watchUser(OTHER_USER);

    await harness.caller.send({
      channelId: CHANNEL_ID,
      body: 'ready for review',
      mentions: [{ type: 'user', id: OTHER_USER }],
    });

    expect(harness.announced.some((event) => event.type === 'notification.created')).toBe(true);
  });

  it('leaves a muted member out of an @channel', async () => {
    // Muting is honoured here rather than at delivery: someone who muted a
    // channel asked not to be pulled back into it by a broadcast, which is the
    // whole reason people mute channels.
    const harness = makeCaller({
      replies: [
        [channelRow()],
        [{ id: THREAD_ID }],
        [{ id: MEMBER_ROW }],
        [messageRow()],
        [],
        [],
        [],
      ],
    });

    await harness.caller.send({
      channelId: CHANNEL_ID,
      body: 'deploying in ten',
      mentions: [{ type: 'everyone' }],
    });

    const lookup = harness.ops.find(
      (op) => op.kind === 'select' && op.table === 'channel_members' && op.where.includes('muted'),
    );
    expect(lookup?.where).toContain('is_muted');
    expect(harness.ops.some((op) => op.table === 'notifications')).toBe(false);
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

describe('marking a message unread', () => {
  it('moves the caller’s read position to just before that message', async () => {
    // Unread is `lastMessageAt > lastReadAt`, so "unread from here" has to be a
    // read position strictly earlier than the message — a millisecond before it.
    const harness = makeCaller({ replies: [[messageRef()], [channelRow()], [{ id: MEMBER_ROW }]] });
    await harness.caller.markUnread({ channelId: CHANNEL_ID, messageId: MESSAGE_ID });

    const update = harness.ops.at(-1);
    expect(update?.table).toBe('channel_members');
    expect(update?.params).toContain(USER_ID);
    expect(JSON.stringify(update?.set)).toContain('2026-03-01T09:59:59.999Z');
  });

  it('refuses a message that belongs to a different channel', async () => {
    // The route carries both ids, so a mismatch is a stale link or a probe. A
    // reply in a thread has no place on a channel's unread line either way.
    const harness = makeCaller({
      replies: [[messageRef({ channelId: uuid(999) })], [channelRow()], [{ id: MEMBER_ROW }]],
    });

    await expect(
      harness.caller.markUnread({ channelId: CHANNEL_ID, messageId: MESSAGE_ID }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('the unification', () => {
  it('links a converted message to the item rather than copying it', async () => {
    // The edge is the whole feature. A copy would fork the discussion: the item
    // would hold a snapshot that stops updating the moment anyone says anything
    // else, and the thread would carry a decision nothing points at.
    const harness = makeCaller({
      replies: [
        [messageRef()], // readVisibleMessage
        [channelRow()], // its channel
        [{ body: 'we should rewrite the importer' }], // the body a title comes from
        [{ sequence: 7, key: 'DS' }], // sequence claim
        [{ id: uuid(78) }], // default state
        [], // last sortOrder
        [{ id: WORK_ITEM_ID, sequence: 7 }], // the item
        [], // the link
        [], // activity
      ],
    });
    await harness.watchChannel();

    await expect(
      harness.caller.convertToWorkItem({ messageId: MESSAGE_ID, projectId: PROJECT_ID }),
    ).resolves.toMatchObject({ id: WORK_ITEM_ID, identifier: 'DS-7' });

    const linkWrite = harness.ops.find((op) => op.table === 'work_item_message_links');
    expect(linkWrite?.kind).toBe('insert');
    expect(linkWrite?.values[0]).toMatchObject({
      linkType: 'created_from',
      workItemId: WORK_ITEM_ID,
      messageId: MESSAGE_ID,
    });
    expect(harness.announced[0]).toMatchObject({ type: 'message.linked' });
  });

  it('takes the title from the message when none is given', async () => {
    const harness = makeCaller({
      replies: [
        [messageRef()],
        [channelRow()],
        [{ body: 'rewrite the importer\nand the adapter too' }],
        [{ sequence: 8, key: 'DS' }],
        [{ id: uuid(78) }],
        [],
        [{ id: WORK_ITEM_ID, sequence: 8 }],
        [],
        [],
      ],
    });
    await harness.caller.convertToWorkItem({ messageId: MESSAGE_ID, projectId: PROJECT_ID });

    const insert = harness.ops.find((op) => op.table === 'work_items' && op.kind === 'insert');
    // The first line only. A work item titled with three paragraphs is a work
    // item nobody can scan in a list.
    expect(insert?.values[0]).toMatchObject({ title: 'rewrite the importer' });
  });

  it('refuses a message with no text to title an item with', async () => {
    const harness = makeCaller({ replies: [[messageRef()], [channelRow()], [{ body: '   ' }]] });
    await expect(
      harness.caller.convertToWorkItem({ messageId: MESSAGE_ID, projectId: PROJECT_ID }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('will not convert a message from a channel the caller cannot see', async () => {
    const harness = makeCaller({ replies: [[messageRef()], []] });
    await expect(
      harness.caller.convertToWorkItem({ messageId: MESSAGE_ID, projectId: PROJECT_ID }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('writes a backlink when a message mentions a work item', async () => {
    const harness = makeCaller({
      replies: [
        [channelRow()],
        [{ id: THREAD_ID }],
        [{ id: MEMBER_ROW }],
        [messageRow()],
        [], // thread counters
        [], // channel counters
        [{ id: WORK_ITEM_ID }], // which mentioned ids are actually reachable
        [], // the links
      ],
    });

    await harness.caller.send({
      channelId: CHANNEL_ID,
      body: 'blocked on DS-7',
      mentions: [{ type: 'work_item', id: WORK_ITEM_ID }],
    });

    const linkWrite = harness.ops.find((op) => op.table === 'work_item_message_links');
    expect(linkWrite?.kind).toBe('insert');
    // Same table as a conversion, different direction — read by work item for
    // the item's discussions, by message for the chip in chat.
    expect(linkWrite?.values[0]).toMatchObject({
      linkType: 'mentioned_in',
      workItemId: WORK_ITEM_ID,
    });
  });

  it('ignores a mentioned id the caller cannot reach', async () => {
    // Row-level security means the select cannot see another workspace's item,
    // and a mention naming nothing readable should not fail the message someone
    // just wrote.
    const harness = makeCaller({
      replies: [
        [channelRow()],
        [{ id: THREAD_ID }],
        [{ id: MEMBER_ROW }],
        [messageRow()],
        [],
        [],
        [], // nothing reachable
      ],
    });

    await expect(
      harness.caller.send({
        channelId: CHANNEL_ID,
        body: 'blocked on something elsewhere',
        mentions: [{ type: 'work_item', id: uuid(79) }],
      }),
    ).resolves.toMatchObject({ id: MESSAGE_ID });

    expect(harness.ops.some((op) => op.table === 'work_item_message_links')).toBe(false);
  });

  it('creates a work item’s thread on first comment, not with the item', async () => {
    // Most work items never get a comment. A thread per item would be a table
    // the size of the tracker holding nothing.
    const harness = makeCaller({
      replies: [
        [{ id: WORK_ITEM_ID, projectId: PROJECT_ID, title: 'x', sequence: 1, stateId: null }],
        [], // no thread yet
        [{ id: THREAD_ID }], // created now
        [messageRow({ channelId: null })],
        [], // thread counters
        [], // assignees, for the comment notification
      ],
    });

    await harness.caller.send({ workItemId: WORK_ITEM_ID, body: 'looking at this now' });

    const threadInsert = harness.ops.find((op) => op.table === 'threads' && op.kind === 'insert');
    expect(threadInsert?.values[0]).toMatchObject({
      ownerType: 'work_item',
      ownerWorkItemId: WORK_ITEM_ID,
    });
    // No channel means no membership gate: anyone who can see the item can
    // comment on it.
    expect(harness.ops.some((op) => op.table === 'channel_members')).toBe(false);
  });
});

/**
 * Pinning: two columns that were projected into every list response and set by
 * nothing, so a client could render a pin indicator no path could turn on.
 */
describe('pinning', () => {
  it('stamps who pinned it, not only when', async () => {
    // "Who decided this was the important one" is most of what a pin is for.
    const harness = makeCaller({
      replies: [[messageRef()], [channelRow()], [messageRow({ pinnedAt: new Date() })]],
    });
    await harness.caller.setPinned({ id: MESSAGE_ID, pinned: true });

    const update = harness.ops.find((op) => op.kind === 'update' && op.table === 'messages');
    expect(update?.set?.pinnedAt).toBeInstanceOf(Date);
    expect(update?.set?.pinnedById).toBe(USER_ID);
  });

  it('clears both columns on unpin, so no stale author is left behind', async () => {
    const harness = makeCaller({
      replies: [[messageRef()], [channelRow()], [messageRow()]],
    });
    await harness.caller.setPinned({ id: MESSAGE_ID, pinned: false });

    const update = harness.ops.find((op) => op.kind === 'update' && op.table === 'messages');
    expect(update?.set?.pinnedAt).toBeNull();
    expect(update?.set?.pinnedById).toBeNull();
  });

  it('will not list the pins of a channel the caller cannot see', async () => {
    // The visibility rule runs before any message is read. Without it, pins
    // are a readable summary of a private conversation.
    const harness = makeCaller({ replies: [[]] });
    await expect(harness.caller.pinned({ channelId: CHANNEL_ID })).rejects.toMatchObject({
      cause: { code: 'NOT_FOUND' },
    });
  });

  it('orders by when it was pinned, not when it was written', async () => {
    // A pin is an act. The most recent decision is the one people came for.
    const harness = makeCaller({ replies: [[channelRow()], [messageRow()]] });
    await harness.caller.pinned({ channelId: CHANNEL_ID });

    const read = harness.ops.find((op) => op.kind === 'select' && op.table === 'messages');
    expect(read?.orderBy.join(' ')).toContain('pinned_at');
  });
});

describe('who hears about a message', () => {
  const notification = (harness: {
    ops: Array<{ table: string; values: Record<string, unknown>[] }>;
  }) => harness.ops.find((op) => op.table === 'notifications')?.values ?? [];

  it('tells the other person in a direct message, and not the author', async () => {
    const harness = makeCaller({
      replies: [
        [channelRow({ type: 'dm', name: null })],
        [{ id: THREAD_ID }],
        [{ id: MEMBER_ROW }],
        [messageRow()],
        [], // thread counters
        [], // channel counters
        [{ userId: OTHER_USER }, { userId: USER_ID }], // who is in the conversation
        [], // notification insert
        [], // do-not-disturb state
      ],
    });

    await harness.caller.send({ channelId: CHANNEL_ID, body: 'got a minute?' });

    const rows = notification(harness);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: OTHER_USER,
      type: 'direct_message',
      url: `/c/${CHANNEL_ID}`,
    });
  });

  it('says nothing extra for an ordinary channel message', async () => {
    const harness = makeCaller({
      replies: [[channelRow()], [{ id: THREAD_ID }], [{ id: MEMBER_ROW }], [messageRow()], [], []],
    });

    await harness.caller.send({ channelId: CHANNEL_ID, body: 'morning' });

    expect(harness.ops.some((op) => op.table === 'notifications')).toBe(false);
  });

  it('tells the author of a thread when somebody replies, linking to the thread', async () => {
    const harness = makeCaller({
      replies: [
        [messageRef({ authorId: OTHER_USER })], // the root, visible
        [channelRow()], // its channel, visible
        [{ id: THREAD_ID }], // the reply thread already exists
        [{ id: MEMBER_ROW }], // membership
        [messageRow()],
        [], // thread counters
        [], // channel counters
        [], // the root's reply count
        [{ userId: OTHER_USER }, { userId: USER_ID }], // who is in the thread
        [], // nobody in it silenced the channel
        [], // notification insert
        [], // do-not-disturb state
      ],
    });

    await harness.caller.send({ replyToMessageId: MESSAGE_ID, body: 'on it' });

    const rows = notification(harness);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: OTHER_USER,
      type: 'comment',
      url: `/c/${CHANNEL_ID}?thread=${MESSAGE_ID}`,
    });
  });

  it('tells the people assigned to a task when it gets a comment', async () => {
    const harness = makeCaller({
      replies: [
        [{ id: WORK_ITEM_ID, projectId: PROJECT_ID, title: 'x', sequence: 1, stateId: null }],
        [{ id: THREAD_ID }], // the item's thread
        [messageRow({ channelId: null })],
        [], // thread counters
        [{ userId: OTHER_USER }], // assignees
        [], // notification insert
        [], // do-not-disturb state
      ],
    });

    await harness.caller.send({ workItemId: WORK_ITEM_ID, body: 'this is ready' });

    expect(notification(harness)[0]).toMatchObject({
      userId: OTHER_USER,
      type: 'comment',
      entityType: 'work_item',
      url: `/i/${WORK_ITEM_ID}`,
    });
  });

  it('tells the author when somebody else reacts, and nobody when you react to yourself', async () => {
    const someoneElse = makeCaller({
      replies: [
        [messageRef({ authorId: OTHER_USER })],
        [channelRow()],
        [], // no such reaction yet
        [], // the reaction insert
        [], // notification insert
        [], // do-not-disturb state
      ],
    });
    await someoneElse.caller.react({ id: MESSAGE_ID, emoji: 'tada' });
    expect(notification(someoneElse)[0]).toMatchObject({
      userId: OTHER_USER,
      type: 'reaction',
      metadata: { emoji: 'tada' },
    });

    const yourself = makeCaller({ replies: [[messageRef()], [channelRow()], [], []] });
    await yourself.caller.react({ id: MESSAGE_ID, emoji: 'tada' });
    expect(yourself.ops.some((op) => op.table === 'notifications')).toBe(false);
  });
});
