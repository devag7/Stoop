import { describe, expect, it } from 'vitest';

import { USER_ID, createFakeDb, fakeContext, uuid } from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { savedRouter } from './saved.js';

/**
 * Saved items — one person's private list, inside a shared workspace.
 *
 * Two properties carry the file, and both are the procedure layer's alone.
 * Row-level security scopes to the workspace, so it cannot tell one member's
 * saved list from another's; and a message saved from a channel you were in
 * must stop coming back once you are out of it. Neither is visible in the
 * schema — only in the predicates below.
 */

const DOCUMENT_ID = uuid(120);
const MESSAGE_ID = uuid(121);
const SAVED_ID = uuid(122);

function savedRow(over: Record<string, unknown> = {}) {
  return {
    id: SAVED_ID,
    messageId: MESSAGE_ID,
    documentId: null,
    note: null,
    remindAt: null,
    completedAt: null,
    createdAt: new Date('2026-02-01'),
    ...over,
  };
}

function makeCaller(replies: readonly (readonly Record<string, unknown>[])[] = []) {
  const fake = createFakeDb({ replies });
  return { ...fake, caller: createCallerFactory(savedRouter)(fakeContext(fake.db)) };
}

describe('reading the list', () => {
  it('scopes to the caller, always', async () => {
    // No input names a user, and this proves the predicate is there rather than
    // relying on that. RLS scopes to the tenant; every member of the tenant
    // would otherwise read every other member's list.
    const { caller, ops } = makeCaller([[]]);
    await caller.list({});
    expect(ops[0]?.where).toContain('user_id');
    expect(ops[0]?.params).toContain(USER_ID);
  });

  it('hides what has been ticked off by default', async () => {
    const { caller, ops } = makeCaller([[]]);
    await caller.list({});
    expect(ops[0]?.where).toContain('completed_at');
  });

  it('includes it when asked', async () => {
    // Asserted against the default rather than against a substring: a `not`
    // that matches nothing passes whatever the query says.
    const withCompleted = makeCaller([[]]);
    await withCompleted.caller.list({ includeCompleted: true });

    const withoutCompleted = makeCaller([[]]);
    await withoutCompleted.caller.list({});

    expect(withCompleted.ops[0]?.where).not.toEqual(withoutCompleted.ops[0]?.where);
    expect(withCompleted.ops[0]?.where).not.toContain('completed_at');
  });

  it('joins titles on the read rather than storing a copy', async () => {
    // A message edited after it was saved has to show its current words. A
    // title copied at save time is stale the first time anybody edits it.
    const { caller } = makeCaller([[savedRow()], [{ id: MESSAGE_ID, body: 'Ship the gateway' }]]);
    const result = await caller.list({});
    expect(result.titles[MESSAGE_ID]).toBe('Ship the gateway');
  });

  it('re-checks channel visibility on every read of a saved message', async () => {
    // The row survives being removed from a channel; the content must not.
    const { caller, ops } = makeCaller([[savedRow()], []]);
    await caller.list({});

    const messageQuery = ops[1];
    expect(messageQuery?.where).toContain('channels');
  });

  it('decides visibility by the message’s own channel, so replies are covered', async () => {
    // A reply lives in a thread owned by its root message, whose
    // `owner_channel_id` is null. Keyed on that, every reply in a private
    // channel passed as "not a channel thread" and was readable by anyone.
    const { caller, ops } = makeCaller([[savedRow()], []]);
    await caller.list({});

    const messageQuery = ops[1];
    expect(messageQuery?.where).not.toContain('owner_channel_id');
    expect(messageQuery?.where).toContain('"messages"."channel_id" is null');
  });
});

describe('saving something', () => {
  it('reports a message in a channel the caller cannot see as not found', async () => {
    // NOT_FOUND rather than FORBIDDEN: otherwise saving is an oracle for which
    // private conversations exist.
    const { caller } = makeCaller([[]]);
    await expect(caller.add({ messageId: MESSAGE_ID })).rejects.toMatchObject({
      cause: { code: 'NOT_FOUND' },
    });
  });

  it('files it against the caller, never anyone else', async () => {
    const { caller, ops } = makeCaller([[{ id: MESSAGE_ID }], [], [savedRow()]]);
    await caller.add({ messageId: MESSAGE_ID });

    const insert = ops.find((op) => op.kind === 'insert');
    expect(insert?.values[0]).toMatchObject({ userId: USER_ID });
  });

  it('updates the existing row rather than making a second one', async () => {
    // Saving twice is a thing people do — the button is in the message menu and
    // it is not obvious whether it worked the first time.
    const { caller, ops } = makeCaller([
      [{ id: MESSAGE_ID }],
      [{ id: SAVED_ID }],
      [savedRow({ note: 'later' })],
    ]);
    await caller.add({ messageId: MESSAGE_ID, note: 'later' });

    expect(ops.some((op) => op.kind === 'insert')).toBe(false);
    expect(ops.some((op) => op.kind === 'update')).toBe(true);
  });

  it('un-completes something saved again', async () => {
    // "Save this" on an item already ticked off means you want it back.
    const { caller, ops } = makeCaller([[{ id: MESSAGE_ID }], [{ id: SAVED_ID }], [savedRow()]]);
    await caller.add({ messageId: MESSAGE_ID });

    const update = ops.find((op) => op.kind === 'update');
    expect(update?.set?.completedAt).toBeNull();
  });

  it('refuses two targets at once', async () => {
    const { caller } = makeCaller([]);
    await expect(
      caller.add({ documentId: DOCUMENT_ID, messageId: MESSAGE_ID }),
    ).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
  });

  it('refuses none at all', async () => {
    const { caller } = makeCaller([]);
    await expect(caller.add({})).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});

describe('changing one', () => {
  it('matches only the caller’s own when ticking off', async () => {
    const { caller, ops } = makeCaller([[savedRow({ completedAt: new Date() })]]);
    await caller.setCompleted({ id: SAVED_ID, completed: true });

    const update = ops.find((op) => op.kind === 'update');
    expect(update?.where).toContain('user_id');
    expect(update?.params).toContain(USER_ID);
  });

  it('reports somebody else’s as not found', async () => {
    const { caller } = makeCaller([[]]);
    await expect(caller.setCompleted({ id: SAVED_ID, completed: true })).rejects.toMatchObject({
      cause: { code: 'NOT_FOUND' },
    });
  });

  it('deletes for real, and only the caller’s own', async () => {
    // Not a soft delete: this row is one person's bookmark, and a soft-deleted
    // bookmark is a row nobody can see, nobody can recover, and nobody audits.
    const { caller, ops } = makeCaller([[{ id: SAVED_ID }]]);
    await caller.remove({ id: SAVED_ID });

    const removal = ops.find((op) => op.kind === 'delete');
    expect(removal?.where).toContain('user_id');
    expect(removal?.params).toContain(USER_ID);
  });
});

describe('waking the hosted job clock', () => {
  it('asks to be woken when a reminder is set, at its time', async () => {
    const at = new Date(Date.now() + 3_600_000);
    const woken: Date[] = [];
    const fake = createFakeDb({
      replies: [[{ id: MESSAGE_ID }], [], [savedRow({ remindAt: at })]],
    });
    const caller = createCallerFactory(savedRouter)(
      fakeContext(fake.db, {
        wake: async (time) => {
          woken.push(time);
        },
      }),
    );
    await caller.add({ messageId: MESSAGE_ID, remindAt: at });
    expect(woken).toEqual([at]);
  });
});
