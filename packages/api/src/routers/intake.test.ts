import { describe, expect, it } from 'vitest';

import { USER_ID, createFakeDb, fakeContext, uuid } from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { intakeRouter } from './intake.js';

/**
 * Intake and triage.
 *
 * The interesting moment is `accept`, which creates a work item and changes a
 * status. Both writes are in the choke point's transaction, so an accepted row
 * can never point at an item that was not created — and the triage columns are
 * cleared on the way through, so a row that was snoozed and is now declined
 * does not keep a date that means nothing.
 */

const INTAKE_ID = uuid(110);
const PROJECT_ID = uuid(111);
const ITEM_ID = uuid(112);

function intakeRow(over: Record<string, unknown> = {}) {
  return {
    id: INTAKE_ID,
    projectId: PROJECT_ID,
    title: 'Please add SSO',
    description: 'Our security team needs it.',
    status: 'pending',
    source: 'manual',
    workItemId: null,
    duplicateOfWorkItemId: null,
    submittedByUserId: USER_ID,
    submitterName: null,
    submitterEmail: null,
    triagedById: null,
    triagedAt: null,
    declineReason: null,
    snoozedUntil: null,
    createdAt: new Date('2026-01-01'),
    ...over,
  };
}

/** What `readItem` projects. */
const READ = [
  { id: INTAKE_ID, projectId: PROJECT_ID, title: 'Please add SSO', description: 'Needed.' },
];

function makeCaller(replies: readonly (readonly Record<string, unknown>[])[] = []) {
  const fake = createFakeDb({ role: 'admin', replies });
  return { ...fake, caller: createCallerFactory(intakeRouter)(fakeContext(fake.db)) };
}

describe('the queue', () => {
  it('shows the oldest pending request first, because a queue is a queue', async () => {
    const { caller, ops } = makeCaller([[]]);
    await caller.list({ status: 'pending' });
    expect(ops[0]?.orderBy.join(' ')).toContain('asc');
  });

  it('shows everything else newest first', async () => {
    const { caller, ops } = makeCaller([[]]);
    await caller.list({ status: 'declined' });
    expect(ops[0]?.orderBy.join(' ')).toContain('desc');
  });
});

describe('filing a request', () => {
  it('records who filed it, so an internal request is distinguishable', async () => {
    const { caller, ops } = makeCaller([[intakeRow()]]);
    await caller.create({ projectId: PROJECT_ID, title: 'Please add SSO' });
    expect(ops[0]?.values[0]).toMatchObject({ submittedByUserId: USER_ID, status: 'pending' });
  });
});

describe('accepting', () => {
  it('refuses a request from another workspace before creating anything', async () => {
    const { caller, ops } = makeCaller([[]]);
    await expect(caller.accept({ id: INTAKE_ID })).rejects.toMatchObject({
      cause: { code: 'NOT_FOUND' },
    });
    expect(ops.some((op) => op.kind === 'insert')).toBe(false);
  });

  it('points the accepted row at what it became', async () => {
    // Without the pointer the trail from request to work is gone, which is
    // most of why intake is a separate list rather than a status.
    //
    // The queue below is `insertWorkItem`'s real sequence — claim the
    // sequence, resolve a default state, find the last sort order, insert —
    // followed by this router's own update. Driving the real path is the
    // point: a test that stubbed it would prove the two writes happen, not
    // that they happen in one transaction in the right order.
    const { caller, ops } = makeCaller([
      READ,
      [{ sequence: 5, key: 'PLT' }],
      [{ id: uuid(113) }],
      [{ sortOrder: 100 }],
      [{ id: ITEM_ID, sequence: 5 }],
      [intakeRow({ status: 'accepted', workItemId: ITEM_ID })],
    ]);

    const result = await caller.accept({ id: INTAKE_ID });

    const update = ops.find((op) => op.kind === 'update' && op.table === 'intake_items');
    expect(update?.set).toMatchObject({
      status: 'accepted',
      workItemId: ITEM_ID,
      triagedById: USER_ID,
    });
    expect(result.workItem.id).toBe(ITEM_ID);
  });

  it('reads the request before it creates anything', async () => {
    // Order matters: creating the work item first and then discovering the
    // request is not readable would leave an orphan item behind.
    const { caller, ops } = makeCaller([[]]);
    await expect(caller.accept({ id: INTAKE_ID })).rejects.toThrow();
    expect(ops[0]?.table).toBe('intake_items');
    expect(ops[0]?.kind).toBe('select');
  });
});

describe('triaging without accepting', () => {
  it('insists on an item when marking a duplicate', async () => {
    // "Duplicate of nothing" is a status that tells the requester nothing.
    const { caller } = makeCaller([]);
    await expect(caller.triage({ id: INTAKE_ID, status: 'duplicate' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
  });

  it('insists on a date when snoozing', async () => {
    const { caller } = makeCaller([]);
    await expect(caller.triage({ id: INTAKE_ID, status: 'snoozed' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
  });

  it('clears the columns the other outcomes use', async () => {
    // A row that was snoozed and is now declined must not keep a date, or the
    // queue shows it coming back on a day nobody chose.
    const { caller, ops } = makeCaller([READ, [intakeRow({ status: 'declined' })]]);
    await caller.triage({ id: INTAKE_ID, status: 'declined', declineReason: 'Out of scope' });

    const update = ops.find((op) => op.kind === 'update');
    expect(update?.set).toMatchObject({
      status: 'declined',
      declineReason: 'Out of scope',
      snoozedUntil: null,
      duplicateOfWorkItemId: null,
    });
  });

  it('stamps who triaged it and when', async () => {
    const { caller, ops } = makeCaller([READ, [intakeRow({ status: 'declined' })]]);
    await caller.triage({ id: INTAKE_ID, status: 'declined' });

    const update = ops.find((op) => op.kind === 'update');
    expect(update?.set?.triagedById).toBe(USER_ID);
    expect(update?.set?.triagedAt).toBeInstanceOf(Date);
  });
});
