import { describe, expect, it } from 'vitest';

import { createFakeDb, fakeContext, uuid } from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { goalProgress, goalRouter, targetProgress } from './goal.js';

/**
 * Goals, and the arithmetic under them.
 *
 * `targetProgress` is the whole thing, so it is tested directly rather than
 * through a procedure: every way of getting it wrong produces a number that
 * looks plausible on a dashboard and is not true.
 */

const GOAL_ID = uuid(120);
const TARGET_ID = uuid(121);

/** A full goal row — the fake refuses a fixture missing a projected column. */
function goalRow(over: Record<string, unknown> = {}) {
  return {
    id: GOAL_ID,
    parentGoalId: null,
    name: 'Grow activation',
    description: null,
    ownerId: null,
    teamId: null,
    projectId: null,
    status: 'on_track',
    progress: 0,
    startDate: null,
    endDate: null,
    closedAt: null,
    createdAt: new Date('2026-01-01'),
    ...over,
  };
}

function makeCaller(replies: readonly (readonly Record<string, unknown>[])[] = []) {
  const fake = createFakeDb({ role: 'admin', replies });
  return { ...fake, caller: createCallerFactory(goalRouter)(fakeContext(fake.db)) };
}

describe('how far one target has come', () => {
  it('measures from the start value, not from zero', () => {
    // The failure that makes people stop reading the number: 4,000 → 5,000 is
    // 0% done at 4,000, and a naive current/target says 80%.
    expect(
      targetProgress({ kind: 'number', startValue: 4000, targetValue: 5000, currentValue: 4000 }),
    ).toBe(0);
    expect(
      targetProgress({ kind: 'number', startValue: 4000, targetValue: 5000, currentValue: 4500 }),
    ).toBe(0.5);
  });

  it('handles a target that goes downwards without a direction flag', () => {
    // Reduce crash rate 5% → 1%. The span is signed and the progress along it
    // is not, so nothing special is needed.
    expect(
      targetProgress({ kind: 'percentage', startValue: 5, targetValue: 1, currentValue: 3 }),
    ).toBe(0.5);
  });

  it('clamps rather than reporting more than done', () => {
    // Overshooting is common and "137% complete" makes an average meaningless.
    expect(
      targetProgress({ kind: 'number', startValue: 0, targetValue: 100, currentValue: 137 }),
    ).toBe(1);
  });

  it('never goes below zero when a measure moves the wrong way', () => {
    expect(
      targetProgress({ kind: 'number', startValue: 100, targetValue: 200, currentValue: 50 }),
    ).toBe(0);
  });

  it('treats a boolean as done or not, with nothing between', () => {
    expect(
      targetProgress({ kind: 'boolean', startValue: 0, targetValue: 1, currentValue: 0 }),
    ).toBe(0);
    expect(
      targetProgress({ kind: 'boolean', startValue: 0, targetValue: 1, currentValue: 1 }),
    ).toBe(1);
  });

  it('does not divide by zero when start and target are the same', () => {
    expect(
      targetProgress({ kind: 'number', startValue: 10, targetValue: 10, currentValue: 10 }),
    ).toBe(1);
  });
});

describe('a goal’s own progress', () => {
  it('is the mean of its targets', () => {
    expect(
      goalProgress([
        { kind: 'number', startValue: 0, targetValue: 10, currentValue: 10 },
        { kind: 'number', startValue: 0, targetValue: 10, currentValue: 0 },
      ]),
    ).toBe(0.5);
  });

  it('is zero for a goal with no targets, not one', () => {
    // An objective nobody has attached a measure to is not finished.
    expect(goalProgress([])).toBe(0);
  });
});

describe('keeping the stored number honest', () => {
  it('recomputes after a target moves', async () => {
    // Computing only on read leaves the column permanently wrong, and
    // something eventually reads the column instead of calling this router.
    const { caller, ops } = makeCaller([
      [
        {
          id: TARGET_ID,
          goalId: GOAL_ID,
          name: 'Signups',
          kind: 'number',
          unit: null,
          startValue: 0,
          targetValue: 100,
          currentValue: 50,
          sourceProjectId: null,
          sourceCycleId: null,
        },
      ],
      [{ kind: 'number', startValue: 0, targetValue: 100, currentValue: 50 }],
      [],
    ]);

    await caller.setTargetValue({ targetId: TARGET_ID, currentValue: 50 });
    const update = ops.find((op) => op.kind === 'update' && op.table === 'goals');
    expect(update?.set?.progress).toBe(0.5);
  });

  it('recomputes after a target is removed', async () => {
    // Otherwise deleting a lagging measure is a way to improve a goal without
    // doing anything.
    const { caller, ops } = makeCaller([
      [{ id: TARGET_ID, goalId: GOAL_ID }],
      [{ kind: 'number', startValue: 0, targetValue: 10, currentValue: 10 }],
      [],
    ]);
    await caller.removeTarget({ targetId: TARGET_ID });

    const update = ops.find((op) => op.kind === 'update' && op.table === 'goals');
    expect(update?.set?.progress).toBe(1);
  });
});

describe('closing a goal', () => {
  it('stamps when it closed', async () => {
    // "Completed" with no date leaves the first question anybody asks of a
    // finished objective unanswerable.
    const { caller, ops } = makeCaller([[goalRow({ status: 'completed' })]]);
    await caller.update({ id: GOAL_ID, status: 'completed' });
    const update = ops.find((op) => op.kind === 'update');
    expect(update?.set?.closedAt).toBeInstanceOf(Date);
  });

  it('clears the date when a goal is reopened', async () => {
    const { caller, ops } = makeCaller([[goalRow()]]);
    await caller.update({ id: GOAL_ID, status: 'on_track' });
    const update = ops.find((op) => op.kind === 'update');
    expect(update?.set?.closedAt).toBeNull();
  });
});
