import { describe, expect, it } from 'vitest';

import { USER_ID, createFakeDb, fakeContext, uuid } from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { timeRouter } from './time.js';

/**
 * Timesheets.
 *
 * Two properties carry the whole file. A read never returns somebody else's
 * hours unless the caller is allowed everyone's, and a write is always the
 * caller's own — no input names a user, so there is no shape of call that logs
 * time against a colleague. Both matter because this is the one record in the
 * product with money attached to a person's name.
 */

const ITEM_ID = uuid(95);
const PROJECT_ID = uuid(96);
const ENTRY_ID = uuid(97);
const OTHER_USER = uuid(98);

const ITEM = [{ id: ITEM_ID, projectId: PROJECT_ID }];

function entryRow(over: Record<string, unknown> = {}) {
  return {
    id: ENTRY_ID,
    projectId: PROJECT_ID,
    workItemId: ITEM_ID,
    userId: USER_ID,
    description: null,
    startedAt: new Date('2026-01-01T09:00:00Z'),
    endedAt: null,
    durationSeconds: 0,
    isBillable: false,
    source: 'timer',
    createdAt: new Date('2026-01-01T09:00:00Z'),
    ...over,
  };
}

function makeCaller(
  replies: readonly (readonly Record<string, unknown>[])[] = [],
  role = 'member',
) {
  const fake = createFakeDb({ role: role as never, replies });
  return { ...fake, caller: createCallerFactory(timeRouter)(fakeContext(fake.db)) };
}

describe('reading hours', () => {
  it('scopes to the caller by default', async () => {
    const { caller, ops } = makeCaller([[], [{ totalSeconds: '0', billableSeconds: '0' }]]);
    await caller.list({});
    expect(ops[0]?.params).toContain(USER_ID);
  });

  it('refuses somebody else’s hours without the permission to read everyone’s', async () => {
    const { caller } = makeCaller([], 'member');
    await expect(caller.list({ userId: OTHER_USER })).rejects.toMatchObject({
      cause: { code: 'FORBIDDEN' },
    });
  });

  it('allows an admin to read another person’s', async () => {
    const { caller, ops } = makeCaller(
      [[], [{ totalSeconds: '0', billableSeconds: '0' }]],
      'admin',
    );
    await caller.list({ userId: OTHER_USER });
    expect(ops[0]?.params).toContain(OTHER_USER);
  });

  it('still defaults an admin to their own, rather than to everyone', async () => {
    // Defaulting to the whole workspace for an admin makes the common call the
    // surprising one, and an unscoped timesheet read is the failure to avoid.
    const { caller, ops } = makeCaller(
      [[], [{ totalSeconds: '0', billableSeconds: '0' }]],
      'admin',
    );
    await caller.list({});
    expect(ops[0]?.params).toContain(USER_ID);
  });

  it('totals in the database rather than by adding up one page', async () => {
    // A limit of 100 would otherwise report a week as whatever the first
    // hundred rows happened to be.
    const { caller } = makeCaller([
      [entryRow({ durationSeconds: 60 })],
      [{ totalSeconds: '7200', billableSeconds: '3600' }],
    ]);
    const result = await caller.list({});
    expect(result.totalSeconds).toBe(7200);
    expect(result.billableSeconds).toBe(3600);
  });
});

describe('the timer', () => {
  it('refuses a second one while the first runs', async () => {
    // Auto-stopping the first is a guess, and the guess costs somebody an
    // afternoon they cannot reconstruct.
    const { caller } = makeCaller([ITEM, [{ id: ENTRY_ID }]]);
    await expect(caller.start({ workItemId: ITEM_ID })).rejects.toMatchObject({
      cause: { code: 'CONFLICT' },
    });
  });

  it('takes the project from the item rather than from the caller', async () => {
    // A caller-supplied project id is one that can disagree with the item's,
    // and a timesheet against the wrong project is a wrong invoice.
    const { caller, ops } = makeCaller([ITEM, [], [entryRow()]]);
    await caller.start({ workItemId: ITEM_ID });

    const insert = ops.find((op) => op.kind === 'insert');
    expect(insert?.values[0]).toMatchObject({ projectId: PROJECT_ID, workItemId: ITEM_ID });
  });

  it('logs against the caller, never anyone else', async () => {
    const { caller, ops } = makeCaller([ITEM, [], [entryRow()]]);
    await caller.start({ workItemId: ITEM_ID });
    expect(ops.find((op) => op.kind === 'insert')?.values[0]).toMatchObject({ userId: USER_ID });
  });

  it('refuses an item from another workspace', async () => {
    const { caller } = makeCaller([[]]);
    await expect(caller.start({ workItemId: ITEM_ID })).rejects.toMatchObject({
      cause: { code: 'NOT_FOUND' },
    });
  });

  it('computes the duration on the server when stopping', async () => {
    // A duration the caller supplies is a duration the caller can choose, and
    // this is a billing record.
    const started = new Date(Date.now() - 90_000);
    const { caller, ops } = makeCaller([
      [{ id: ENTRY_ID, startedAt: started }],
      [entryRow({ endedAt: new Date(), durationSeconds: 90 })],
    ]);
    await caller.stop({});

    const update = ops.find((op) => op.kind === 'update');
    expect(update?.set?.durationSeconds).toBeGreaterThanOrEqual(89);
    expect(update?.set?.durationSeconds).toBeLessThanOrEqual(92);
  });

  it('says so when there is no timer to stop', async () => {
    const { caller } = makeCaller([[]]);
    await expect(caller.stop({})).rejects.toMatchObject({ cause: { code: 'NOT_FOUND' } });
  });
});

describe('logging time by hand', () => {
  it('refuses an end before its start', async () => {
    const { caller } = makeCaller([]);
    await expect(
      caller.log({
        workItemId: ITEM_ID,
        startedAt: new Date('2026-01-02T10:00:00Z'),
        endedAt: new Date('2026-01-02T09:00:00Z'),
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('computes the duration from the pair rather than trusting one', async () => {
    const { caller, ops } = makeCaller([ITEM, [entryRow()]]);
    await caller.log({
      workItemId: ITEM_ID,
      startedAt: new Date('2026-01-02T09:00:00Z'),
      endedAt: new Date('2026-01-02T11:30:00Z'),
    });

    expect(ops.find((op) => op.kind === 'insert')?.values[0]).toMatchObject({
      durationSeconds: 9000,
    });
  });
});

describe('deleting an entry', () => {
  it('matches only the caller’s own, at every role', async () => {
    // Deleting somebody's timesheet entry changes what they are paid for, so
    // this is not a moderation action even for an owner.
    const { caller, ops } = makeCaller([[{ id: ENTRY_ID }]], 'owner');
    await caller.remove({ id: ENTRY_ID });

    const update = ops.find((op) => op.kind === 'update');
    expect(update?.where).toContain('user_id');
    expect(update?.params).toContain(USER_ID);
  });
});
