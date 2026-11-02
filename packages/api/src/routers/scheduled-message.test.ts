import { describe, expect, it } from 'vitest';

import { USER_ID, createFakeDb, fakeContext, uuid } from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { scheduledMessageRouter } from './scheduled-message.js';

/**
 * Send later.
 *
 * The rules worth pinning are the ones that keep it private and keep it honest:
 * the author is always the caller and never an input, every read and write is
 * scoped to that person (row-level security only scopes to the workspace), and
 * a time that makes no sense is refused before anything is stored.
 */

const CHANNEL_ID = uuid(140);
const ROW_ID = uuid(141);
const MEMBER_ROW = uuid(142);
const HOUR = 3_600_000;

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

function scheduledRow(over: Record<string, unknown> = {}) {
  return {
    id: ROW_ID,
    channelId: CHANNEL_ID,
    replyToMessageId: null,
    body: 'see you Monday',
    sendAt: new Date(Date.now() + 2 * HOUR),
    status: 'pending',
    error: null,
    createdAt: new Date(),
    ...over,
  };
}

function makeCaller(replies: readonly (readonly Record<string, unknown>[])[] = []) {
  const fake = createFakeDb({ replies });
  return { ...fake, caller: createCallerFactory(scheduledMessageRouter)(fakeContext(fake.db)) };
}

describe('scheduling a message', () => {
  it('stores it as the caller, in the channel, for the time given', async () => {
    const at = new Date(Date.now() + 2 * HOUR);
    const { caller, ops } = makeCaller([
      [channelRow()],
      [{ id: MEMBER_ROW }], // assertCanPost
      [{ count: 0 }], // pending so far
      [scheduledRow({ sendAt: at })],
    ]);

    await expect(
      caller.create({ channelId: CHANNEL_ID, body: 'see you Monday', sendAt: at }),
    ).resolves.toMatchObject({ id: ROW_ID, status: 'pending' });

    const insert = ops.find((op) => op.kind === 'insert');
    expect(insert?.table).toBe('scheduled_messages');
    // The author comes from the session. No input can name someone else.
    expect(insert?.values[0]).toMatchObject({
      authorId: USER_ID,
      channelId: CHANNEL_ID,
      body: 'see you Monday',
    });
  });

  it('refuses a time that is not in the future, before touching the database', async () => {
    const { caller, ops } = makeCaller();
    await expect(
      caller.create({ channelId: CHANNEL_ID, body: 'hi', sendAt: new Date(Date.now() - HOUR) }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(ops).toHaveLength(0);
  });

  it('refuses a time more than 120 days out', async () => {
    const { caller, ops } = makeCaller();
    await expect(
      caller.create({
        channelId: CHANNEL_ID,
        body: 'hi',
        sendAt: new Date(Date.now() + 121 * 24 * HOUR),
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(ops).toHaveLength(0);
  });

  it('refuses an archived channel, so nothing is scheduled into a dead end', async () => {
    const { caller, ops } = makeCaller([[channelRow({ archivedAt: new Date() })]]);
    await expect(
      caller.create({
        channelId: CHANNEL_ID,
        body: 'hi',
        sendAt: new Date(Date.now() + HOUR),
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(ops.some((op) => op.kind === 'insert')).toBe(false);
  });

  it('refuses when the caller is not in the channel', async () => {
    const { caller } = makeCaller([[channelRow()], []]);
    await expect(
      caller.create({ channelId: CHANNEL_ID, body: 'hi', sendAt: new Date(Date.now() + HOUR) }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('stops at the per-person limit', async () => {
    const { caller, ops } = makeCaller([[channelRow()], [{ id: MEMBER_ROW }], [{ count: 100 }]]);
    await expect(
      caller.create({ channelId: CHANNEL_ID, body: 'hi', sendAt: new Date(Date.now() + HOUR) }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(ops.some((op) => op.kind === 'insert')).toBe(false);
  });
});

describe('reading, changing and cancelling', () => {
  it('lists only the caller’s own, and only what is still to happen', async () => {
    const { caller, ops } = makeCaller([
      [{ ...scheduledRow(), channelName: 'Engineering', channelType: 'public' }],
    ]);
    const { items } = await caller.list({});

    expect(items).toHaveLength(1);
    const read = ops[0];
    expect(read?.table).toBe('scheduled_messages');
    expect(read?.params).toContain(USER_ID);
    // A sent message is in its channel and a cancelled one is gone.
    expect(read?.params).not.toContain('sent');
    expect(read?.params).not.toContain('cancelled');
  });

  it.each([
    [
      'update',
      (c: ReturnType<typeof makeCaller>['caller']) => c.update({ id: ROW_ID, body: 'edited' }),
    ],
    ['sendNow', (c: ReturnType<typeof makeCaller>['caller']) => c.sendNow({ id: ROW_ID })],
    ['cancel', (c: ReturnType<typeof makeCaller>['caller']) => c.cancel({ id: ROW_ID })],
  ])('%s is scoped to the caller and only to unfinished messages', async (_name, call) => {
    const { caller, ops } = makeCaller([[scheduledRow()]]);
    await call(caller);

    const write = ops.find((op) => op.kind === 'update');
    expect(write?.table).toBe('scheduled_messages');
    expect(write?.params).toContain(USER_ID);
    // Pending or failed — never `sending` (already on its way) or `sent`.
    expect(write?.params).toContain('pending');
    expect(write?.params).toContain('failed');
    expect(write?.params).not.toContain('sending');
  });

  it.each([
    [
      'update',
      (c: ReturnType<typeof makeCaller>['caller']) => c.update({ id: ROW_ID, body: 'edited' }),
    ],
    ['sendNow', (c: ReturnType<typeof makeCaller>['caller']) => c.sendNow({ id: ROW_ID })],
    ['cancel', (c: ReturnType<typeof makeCaller>['caller']) => c.cancel({ id: ROW_ID })],
  ])('%s reports another person’s or an already-sent message as not found', async (_name, call) => {
    const { caller } = makeCaller([[]]);
    await expect(call(caller)).rejects.toMatchObject({ cause: { code: 'NOT_FOUND' } });
  });

  it('re-arms a failed message when it is given a new time', async () => {
    const { caller, ops } = makeCaller([[scheduledRow({ status: 'pending' })]]);
    await caller.update({ id: ROW_ID, sendAt: new Date(Date.now() + 3 * HOUR) });

    const write = ops.find((op) => op.kind === 'update');
    expect(JSON.stringify(write?.set)).toContain('"status":"pending"');
    expect(JSON.stringify(write?.set)).toContain('"error":null');
  });
});

describe('waking the hosted job clock', () => {
  /** A caller whose context records each wake-up, as the hosted app would send it. */
  function wakingCaller(replies: readonly (readonly Record<string, unknown>[])[]) {
    const woken: Date[] = [];
    const fake = createFakeDb({ replies });
    const caller = createCallerFactory(scheduledMessageRouter)(
      fakeContext(fake.db, {
        wake: async (at) => {
          woken.push(at);
        },
      }),
    );
    return { caller, woken };
  }

  it('asks to be woken at the time a message is scheduled for, once it is stored', async () => {
    const at = new Date(Date.now() + 2 * HOUR);
    const { caller, woken } = wakingCaller([
      [channelRow()],
      [{ id: MEMBER_ROW }],
      [{ count: 0 }],
      [scheduledRow({ sendAt: at })],
    ]);
    await caller.create({ channelId: CHANNEL_ID, body: 'see you Monday', sendAt: at });
    expect(woken).toEqual([at]);
  });

  it('wakes nobody when nothing was scheduled', async () => {
    const at = new Date(Date.now() + 2 * HOUR);
    const { caller, woken } = wakingCaller([[channelRow()], []]);
    await expect(
      caller.create({ channelId: CHANNEL_ID, body: 'see you Monday', sendAt: at }),
    ).rejects.toThrow();
    expect(woken).toEqual([]);
  });

  it('asks to be woken now when the author says send it now', async () => {
    const now = new Date();
    const { caller, woken } = wakingCaller([[scheduledRow({ sendAt: now })]]);
    await caller.sendNow({ id: ROW_ID });
    expect(woken).toEqual([now]);
  });
});
