import { type RealtimeEvent, createInMemoryBus, topics } from '@sprintwire/realtime';
import { describe, expect, it } from 'vitest';

import { USER_ID, WORKSPACE_ID, createFakeDb, fakeContext, uuid } from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { channelRouter } from './channel.js';

/**
 * Channels, and the one rule row-level security cannot enforce.
 *
 * A private channel lives inside the workspace boundary, so the policy — which
 * scopes to the workspace — will hand it to any member. The visibility
 * predicate is the only thing standing between a colleague and a conversation
 * they are not in, which makes "is the predicate actually in this query" the
 * assertion worth making on every read.
 *
 * These are the tests that would have caught the bug where a helper is added
 * later and quietly queries `channels` by id without it.
 */

const CHANNEL_ID = uuid(60);
const OTHER_USER = uuid(61);

/**
 * A full channel row.
 *
 * The fake db refuses a fixture missing a selected column, which is the point:
 * a partial row would make an assertion about a key really an assertion about
 * the fixture.
 */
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

function makeCaller(options: Parameters<typeof createFakeDb>[0] = {}) {
  const fake = createFakeDb(options);
  const bus = createInMemoryBus();
  const announced: RealtimeEvent[] = [];
  return {
    ...fake,
    announced,
    async watchWorkspace() {
      await bus.subscribe(topics.workspace(WORKSPACE_ID), (event) => announced.push(event));
    },
    async watchChannel(id: string) {
      await bus.subscribe(topics.channel(WORKSPACE_ID, id), (event) => announced.push(event));
    },
    caller: createCallerFactory(channelRouter)(fakeContext(fake.db, { bus })),
  };
}

describe('who can see a channel', () => {
  it('carries the membership predicate on the listing', async () => {
    const { caller, ops } = makeCaller({ replies: [[]] });
    await caller.list({});

    const where = ops[0]?.where ?? '';
    // Public to everyone, or a live membership row for this caller. Both halves
    // matter: only the first would expose every private channel, only the
    // second would hide every public one.
    expect(where).toContain('channel_members');
    expect(where).toContain('left_at');
    expect(ops[0]?.params).toContain(USER_ID);
    expect(ops[0]?.params).toContain(WORKSPACE_ID);
  });

  it('carries it on a read by id too', async () => {
    // The id is supplied by the caller, so this is the query an enumeration
    // attack would drive.
    const { caller, ops } = makeCaller({ replies: [[]] });
    await expect(caller.byId({ id: CHANNEL_ID })).rejects.toThrow(/does not exist/);

    expect(ops[0]?.where).toContain('channel_members');
    expect(ops[0]?.params).toContain(USER_ID);
  });

  it('answers NOT_FOUND rather than FORBIDDEN for a channel it will not show', async () => {
    // FORBIDDEN would confirm the channel exists, which turns any id into an
    // oracle for the names of private conversations.
    const { caller } = makeCaller({ replies: [[]] });
    await expect(caller.byId({ id: CHANNEL_ID })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('excludes deleted channels', async () => {
    const { caller, ops } = makeCaller({ replies: [[]] });
    await caller.list({});
    expect(ops[0]?.where).toContain('"channels"."deleted_at" is null');
  });

  it('hides archived channels unless asked', async () => {
    const { caller, ops } = makeCaller({ replies: [[]] });
    await caller.list({});
    expect(ops[0]?.where).toContain('"channels"."archived_at" is null');

    const second = makeCaller({ replies: [[]] });
    await second.caller.list({ includeArchived: true });
    expect(second.ops[0]?.where).not.toContain('"channels"."archived_at" is null');
  });
});

describe('creating a channel', () => {
  it('creates the timeline and the creator’s membership with it', async () => {
    const harness = makeCaller({
      replies: [
        [], // no slug clash
        [channelRow()],
        [], // thread insert
        [], // membership insert
        [], // activity
      ],
    });
    await harness.watchWorkspace();

    await expect(harness.caller.create({ name: 'Engineering' })).resolves.toMatchObject({
      id: CHANNEL_ID,
      slug: 'engineering',
    });

    const tables = harness.ops.map((op) => op.table);
    // A channel with no thread is a conversation with nowhere to speak, and the
    // unique index means the one created here is the only one there can be.
    expect(tables).toContain('threads');
    expect(tables).toContain('channel_members');
    expect(harness.announced[0]).toMatchObject({ type: 'channel.created' });
  });

  it('does not announce a private channel', async () => {
    // The name alone would tell people who cannot see the channel that it
    // exists, and who made it.
    const harness = makeCaller({
      replies: [
        [],
        [channelRow({ type: 'private', name: 'Founders', slug: 'founders' })],
        [],
        [],
        [],
      ],
    });
    await harness.watchWorkspace();

    await harness.caller.create({ name: 'Founders', type: 'private' });
    expect(harness.announced).toHaveLength(0);
  });

  it('refuses a duplicate slug', async () => {
    const harness = makeCaller({ replies: [[{ id: uuid(62) }]] });
    await expect(harness.caller.create({ name: 'Engineering' })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });

  it('refuses a name with nothing sluggable in it', async () => {
    const harness = makeCaller({ replies: [] });
    await expect(harness.caller.create({ name: '///' })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });
});

describe('joining and leaving', () => {
  it('refuses to join a channel that is not public', async () => {
    // Reaching here at all means the caller could already see it, so they are
    // in it and have nothing to join.
    const harness = makeCaller({
      replies: [[channelRow({ type: 'private', name: 'Founders', slug: 'founders' })]],
    });
    await expect(harness.caller.join({ id: CHANNEL_ID })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });

  it('revives a membership rather than inserting a second one', async () => {
    // `channel_members_channel_user_uq` would refuse the insert, and the read
    // state on the existing row is worth keeping across a rejoin.
    const harness = makeCaller({
      replies: [[channelRow()], [{ id: uuid(63), leftAt: new Date('2026-01-01') }], []],
    });
    await harness.watchChannel(CHANNEL_ID);

    await expect(harness.caller.join({ id: CHANNEL_ID })).resolves.toEqual({
      id: CHANNEL_ID,
      joined: true,
    });
    expect(harness.ops.at(-1)?.kind).toBe('update');
    expect(harness.announced[0]).toMatchObject({ type: 'channel.memberJoined' });
  });

  it('is a no-op when the caller is already in', async () => {
    const harness = makeCaller({
      replies: [[channelRow()], [{ id: uuid(63), leftAt: null }]],
    });
    await expect(harness.caller.join({ id: CHANNEL_ID })).resolves.toEqual({
      id: CHANNEL_ID,
      joined: false,
    });
  });

  it('records leaving rather than deleting the row', async () => {
    const harness = makeCaller({
      replies: [[channelRow()], [{ id: uuid(63) }]],
    });
    await harness.watchChannel(CHANNEL_ID);

    await expect(harness.caller.leave({ id: CHANNEL_ID })).resolves.toEqual({
      id: CHANNEL_ID,
      left: true,
    });
    const write = harness.ops.at(-1);
    expect(write?.kind).toBe('update');
    expect(write?.table).toBe('channel_members');
    expect(harness.announced[0]).toMatchObject({ type: 'channel.memberLeft' });
  });
});

describe('members', () => {
  it('refuses to list the members of a channel the caller cannot see', async () => {
    const harness = makeCaller({ replies: [[]] });
    await expect(harness.caller.members({ id: CHANNEL_ID })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    // The membership query must never run for a channel that was not visible.
    expect(harness.ops).toHaveLength(1);
  });

  it('lists only people who have not left', async () => {
    const harness = makeCaller({
      replies: [
        [channelRow()],
        [
          {
            userId: OTHER_USER,
            role: 'member',
            joinedAt: new Date('2026-01-01'),
            name: 'Ada',
            email: 'ada@example.com',
            image: null,
          },
        ],
      ],
    });
    await harness.caller.members({ id: CHANNEL_ID });
    expect(harness.ops[1]?.where).toContain('"channel_members"."left_at" is null');
  });
});

/**
 * Four features whose schema shipped and whose procedures did not.
 *
 * `name`, `topic` and `description` could be set at creation and never
 * changed; `archived_at` was filtered on by `list` and set by nothing, so
 * `includeArchived` switched between everything and everything; and
 * `is_muted`, `is_starred` and `notification_level` were read and written by
 * no code at all. Each looked finished from the schema and from the client
 * types, which is the shape this codebase keeps finding.
 */
describe('changing a channel', () => {
  it('goes through the visibility rule before it updates anything', async () => {
    // Taking the id straight into an UPDATE is the mistake worth making hard:
    // the policy would allow it, and a member of the workspace would be able to
    // rename a private channel they cannot see.
    const { caller, ops } = makeCaller({
      replies: [[channelRow({ type: 'private' })], [channelRow({ name: 'Platform' })], []],
    });
    await caller.update({ id: CHANNEL_ID, name: 'Platform' });

    expect(ops[0]?.kind).toBe('select');
    expect(ops[0]?.where).toContain('exists');
  });

  it('refuses a channel the caller cannot see', async () => {
    const { caller } = makeCaller({ replies: [[]] });
    await expect(caller.update({ id: CHANNEL_ID, name: 'Platform' })).rejects.toMatchObject({
      cause: { code: 'NOT_FOUND' },
    });
  });

  it('leaves the slug where it is when the name moves', async () => {
    // Links to a channel are shared in other channels, in work items and
    // outside the product. A rename that breaks them trades a small tidiness
    // for a class of dead link.
    const { caller, ops } = makeCaller({
      replies: [[channelRow()], [channelRow({ name: 'Platform' })], []],
    });
    await caller.update({ id: CHANNEL_ID, name: 'Platform' });

    const update = ops.find((op) => op.kind === 'update' && op.table === 'channels');
    expect(update?.set).toMatchObject({ name: 'Platform' });
    expect(update?.set).not.toHaveProperty('slug');
  });

  it('writes nothing when the update names no change', async () => {
    const { caller, ops } = makeCaller({ replies: [[channelRow()]] });
    await caller.update({ id: CHANNEL_ID });
    expect(ops.some((op) => op.kind === 'update')).toBe(false);
  });
});

describe('archiving a channel', () => {
  it('sets the column that list has been filtering on all along', async () => {
    const { caller, ops } = makeCaller({
      replies: [[channelRow()], [channelRow({ archivedAt: new Date() })], []],
    });
    await caller.setArchived({ id: CHANNEL_ID, archived: true });

    const update = ops.find((op) => op.kind === 'update' && op.table === 'channels');
    expect(update?.set?.archivedAt).toBeInstanceOf(Date);
  });

  it('clears it again on restore, rather than needing a second column', async () => {
    const { caller, ops } = makeCaller({
      replies: [[channelRow({ archivedAt: new Date() })], [channelRow()], []],
    });
    await caller.setArchived({ id: CHANNEL_ID, archived: false });

    const update = ops.find((op) => op.kind === 'update' && op.table === 'channels');
    expect(update?.set?.archivedAt).toBeNull();
  });

  it('will not archive the default channel', async () => {
    // A workspace needs somewhere everyone can post. Archiving the one channel
    // every new member lands in leaves them with nowhere.
    const { caller } = makeCaller({ replies: [[channelRow({ isDefault: true })]] });
    await expect(caller.setArchived({ id: CHANNEL_ID, archived: true })).rejects.toMatchObject({
      cause: { code: 'CONFLICT' },
    });
  });
});

describe('my own notification preferences', () => {
  it('can only ever touch the caller’s own membership row', async () => {
    // The property that matters. No input here names a user, so there is no
    // shape of call that could mute somebody else — the predicate carries
    // `ctx.actor.userId`, which comes from the session.
    const { caller, ops } = makeCaller({
      replies: [[channelRow()], [{ id: uuid(62) }]],
    });
    await caller.setPreferences({ id: CHANNEL_ID, isMuted: true });

    const update = ops.find((op) => op.kind === 'update' && op.table === 'channel_members');
    expect(update?.params).toContain(USER_ID);
    expect(update?.params).not.toContain(OTHER_USER);
  });

  it('refuses when the caller is not in the channel', async () => {
    // Otherwise it silently updates nothing and reports success, and somebody
    // mutes a channel three times wondering why it keeps notifying them.
    const { caller } = makeCaller({ replies: [[channelRow()], []] });
    await expect(caller.setPreferences({ id: CHANNEL_ID, isMuted: true })).rejects.toMatchObject({
      cause: { code: 'CONFLICT' },
    });
  });
});
