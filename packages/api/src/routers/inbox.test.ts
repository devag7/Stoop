import { type createInMemoryBus, topics } from '@sprintwire/realtime';
import { describe, expect, it } from 'vitest';

import type { WorkspaceContext } from '../context.js';
import { notify, recordActivity } from '../lib/activity.js';
import { USER_ID, WORKSPACE_ID, createFakeDb, fakeContext, uuid } from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { inboxRouter } from './inbox.js';

/**
 * The inbox.
 *
 * The tenancy question here is not the usual one. Everywhere else, row-level
 * security scoping a query to one workspace is the whole answer — a workspace is
 * the boundary. An inbox is inside that boundary: a colleague is in the same
 * scope, and their notifications are still not yours. So every query carries the
 * caller's own id as well, and there is no procedure that takes a user id at
 * all — no shape of call could ask for someone else's.
 */

const ITEM_ID = uuid(50);
const OTHER_USER = uuid(51);
const NOTIFICATION_ID = uuid(52);

function makeCaller(options: Parameters<typeof createFakeDb>[0] = {}) {
  const fake = createFakeDb(options);
  return { ...fake, caller: createCallerFactory(inboxRouter)(fakeContext(fake.db)) };
}

describe('reading the inbox', () => {
  it('asks only for the caller’s own notifications', async () => {
    // The predicate, not the policy, is what separates two members of one team.
    const { caller, ops } = makeCaller({ replies: [[]] });
    await caller.list({});

    expect(ops[0]?.params).toContain(USER_ID);
    expect(ops[0]?.params).toContain(WORKSPACE_ID);
  });

  it('hides archived notifications unless asked', async () => {
    const { caller, ops } = makeCaller({ replies: [[]] });
    await caller.list({});
    expect(ops[0]?.where).toContain('"notifications"."archived_at" is null');
  });

  it('can be narrowed to unread', async () => {
    const { caller, ops } = makeCaller({ replies: [[]] });
    await caller.list({ unreadOnly: true });
    expect(ops[0]?.where).toContain('"notifications"."read_at" is null');
  });

  it('counts only what is unread and not archived', async () => {
    // This matches the partial index the schema declares for it. A badge is
    // rendered on every page, so the query is worth keeping aligned with it.
    const { caller, ops } = makeCaller({ replies: [[{ unread: 3 }]] });

    await expect(caller.unreadCount({})).resolves.toEqual({ unread: 3 });
    expect(ops[0]?.where).toContain('"notifications"."read_at" is null');
    expect(ops[0]?.where).toContain('"notifications"."archived_at" is null');
  });
});

describe('marking read', () => {
  it('will not mark another member’s notification read', async () => {
    // Same workspace, so the policy admits the row. The caller predicate is the
    // only thing that refuses it.
    const { caller, ops } = makeCaller({ replies: [[]] });

    await expect(caller.markRead({ id: NOTIFICATION_ID })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(ops[0]?.params).toContain(USER_ID);
  });

  it('marks one of the caller’s own', async () => {
    const { caller } = makeCaller({ replies: [[{ id: NOTIFICATION_ID }]] });
    await expect(caller.markRead({ id: NOTIFICATION_ID })).resolves.toEqual({
      id: NOTIFICATION_ID,
    });
  });

  it('clears only the caller’s unread when clearing everything', async () => {
    const { caller, ops } = makeCaller({ replies: [[{ id: NOTIFICATION_ID }]] });

    await expect(caller.markAllRead({})).resolves.toEqual({ cleared: 1 });
    expect(ops[0]?.params).toContain(USER_ID);
    expect(ops[0]?.where).toContain('"notifications"."read_at" is null');
  });
});

describe('activity', () => {
  it('reads the history of one entity', async () => {
    const { caller, ops } = makeCaller({ replies: [[]] });
    await caller.activity({ entityType: 'work_item', entityId: ITEM_ID });

    expect(ops[0]?.params).toContain(ITEM_ID);
    expect(ops[0]?.params).toContain(WORKSPACE_ID);
  });
});

/* -------------------------------------------------------------------------- */

/** A context for the writing half, which is not a procedure. */
function writingContext(options: { bus?: ReturnType<typeof createInMemoryBus> } = {}) {
  const fake = createFakeDb({ replies: [[], [], [], []] });
  const context = fakeContext(fake.db, options.bus ? { bus: options.bus } : {}) as WorkspaceContext;

  // `fakeContext` builds the outer context; the writing helpers take the
  // narrowed one the middleware would have produced.
  const emitted: { topic: string; type: string; payload: unknown }[] = [];
  const narrowed = {
    ...context,
    workspace: { id: WORKSPACE_ID, slug: 'acme' },
    role: 'member',
    emit: (event: { topic: string; type: string; payload: unknown }) => emitted.push(event),
  } as unknown as WorkspaceContext;

  return { fake, ctx: narrowed, emitted };
}

describe('writing activity', () => {
  it('records what changed, and what it changed from', async () => {
    // A history entry with only the new value tells you where something ended
    // up and never how it got there.
    const { fake, ctx } = writingContext();

    await recordActivity(ctx, {
      entityType: 'work_item',
      entityId: ITEM_ID,
      action: 'work_item.state_changed',
      field: 'stateId',
      oldValue: 'todo',
      newValue: 'doing',
    });

    expect(fake.ops[0]?.values?.[0]).toMatchObject({
      workspaceId: WORKSPACE_ID,
      actorId: USER_ID,
      action: 'work_item.state_changed',
      field: 'stateId',
      oldValue: 'todo',
      newValue: 'doing',
    });
  });
});

describe('notifying', () => {
  it('does not tell someone what they just did themselves', async () => {
    // Nobody wants to be told they assigned something to themselves.
    const { fake, ctx } = writingContext();

    await notify(ctx, [
      {
        userId: USER_ID,
        type: 'assignment',
        entityType: 'work_item',
        entityId: ITEM_ID,
        title: 'You were assigned',
      },
    ]);

    expect(fake.ops).toHaveLength(0);
  });

  it('sends one notification however many paths led to it', async () => {
    // A mention inside a comment on an item you are assigned to should arrive
    // once, not three times.
    const { fake, ctx } = writingContext();

    await notify(ctx, [
      {
        userId: OTHER_USER,
        type: 'mention',
        entityType: 'work_item',
        entityId: ITEM_ID,
        title: 'a',
      },
      {
        userId: OTHER_USER,
        type: 'mention',
        entityType: 'work_item',
        entityId: ITEM_ID,
        title: 'b',
      },
    ]);

    expect(fake.ops[0]?.values).toHaveLength(1);
  });

  it('announces on each recipient’s own stream', async () => {
    // Not the workspace topic: an inbox on a channel anyone may subscribe to is
    // an inbox anyone can read. The gateway refuses a `user` topic that is not
    // your own, and this is the write side of that rule.
    const { ctx, emitted } = writingContext();

    await notify(ctx, [
      {
        userId: OTHER_USER,
        type: 'mention',
        entityType: 'work_item',
        entityId: ITEM_ID,
        title: 'You were mentioned',
      },
    ]);

    expect(emitted[0]?.topic).toBe(topics.user(WORKSPACE_ID, OTHER_USER));
    expect(emitted[0]?.type).toBe('notification.created');
  });

  it('carries no message body in the event', async () => {
    // The payload reaches a socket whose session may have changed a moment ago.
    // The client fetches the inbox through a procedure, where membership is
    // checked again — so the event says only that there is something to fetch.
    const { ctx, emitted } = writingContext();

    await notify(ctx, [
      {
        userId: OTHER_USER,
        type: 'mention',
        entityType: 'work_item',
        entityId: ITEM_ID,
        title: 'Something confidential',
        body: 'the contents of a private comment',
      },
    ]);

    expect(JSON.stringify(emitted[0]?.payload)).not.toContain('confidential');
    expect(JSON.stringify(emitted[0]?.payload)).not.toContain('private comment');
  });
});
