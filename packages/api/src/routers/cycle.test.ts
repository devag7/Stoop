import { describe, expect, it } from 'vitest';
import {
  OTHER_PROJECT_ID,
  PROJECT_ID,
  WORKSPACE_ID,
  createFakeDb,
  fakeContext,
  uuid,
} from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { cycleRouter } from './cycle.js';

/**
 * Cycles.
 *
 * Membership is `work_items.cycle_id`, so the two risks are both about that
 * column. Deleting a cycle is a soft delete, which means the foreign key never
 * fires and every item keeps pointing at a row nothing will ever show again —
 * `delete` has to null the column itself. And because a cycle belongs to one
 * project, `addWorkItems` has to refuse items from elsewhere rather than
 * quietly corrupting that project's burndown.
 */

const CYCLE_ID = uuid(50);
const ITEM_A = uuid(51);
const ITEM_B = uuid(52);
const FOREIGN_ITEM = uuid(53);

function makeCaller(options: Parameters<typeof createFakeDb>[0] = {}) {
  const fake = createFakeDb(options);
  return { ...fake, caller: createCallerFactory(cycleRouter)(fakeContext(fake.db)) };
}

describe('cycle.delete', () => {
  it('releases its work items instead of leaving them pointing at a deleted cycle', async () => {
    const { caller, ops } = makeCaller({
      replies: [
        [{ id: CYCLE_ID }], // the soft delete
        [{ id: ITEM_A }, { id: ITEM_B }], // the items released
      ],
    });

    await expect(caller.delete({ id: CYCLE_ID })).resolves.toEqual({
      id: CYCLE_ID,
      releasedWorkItems: 2,
    });

    // The cycle itself is soft-deleted, so nothing cascades — which is exactly
    // why the second write has to exist.
    expect(ops[0]?.set?.deletedAt).toBeInstanceOf(Date);
    expect(ops[1]?.table).toBe('work_items');
    expect(ops[1]?.set?.cycleId).toBeNull();
  });

  it('releases only the items that were in this cycle, in this workspace', async () => {
    const { caller, ops } = makeCaller({ replies: [[{ id: CYCLE_ID }], []] });

    await caller.delete({ id: CYCLE_ID });

    expect(ops[1]?.params).toContain(CYCLE_ID);
    expect(ops[1]?.params).toContain(WORKSPACE_ID);
  });

  it('does not touch any work item when the cycle was not found', async () => {
    const { caller, queriesRun } = makeCaller({ replies: [[]] });

    await expect(caller.delete({ id: CYCLE_ID })).rejects.toMatchObject({
      cause: { code: 'NOT_FOUND' },
    });
    expect(queriesRun()).toBe(1);
  });
});

describe('cycle.addWorkItems', () => {
  it('only moves items that belong to the cycle’s own project', async () => {
    const { caller, ops } = makeCaller({
      replies: [
        [{ id: CYCLE_ID, projectId: PROJECT_ID, name: 'Sprint 14' }],
        [
          { id: ITEM_A, cycleId: null },
          { id: ITEM_B, cycleId: null },
        ], // where they were
        // The update matched two of the three ids; the third is in another
        // project, so the predicate excluded it.
        [{ id: ITEM_A }, { id: ITEM_B }],
        [], // history, one row per moved item
        [],
      ],
    });

    const result = await caller.addWorkItems({
      id: CYCLE_ID,
      workItemIds: [ITEM_A, ITEM_B, FOREIGN_ITEM],
    });

    expect(result).toEqual({
      cycleId: CYCLE_ID,
      added: [ITEM_A, ITEM_B],
      skipped: [FOREIGN_ITEM],
    });

    // The project predicate is what makes that a skip rather than a move.
    expect(ops[2]?.params).toContain(PROJECT_ID);
    expect(ops[2]?.where).toMatch(/"work_items"\."project_id" = \$\d/);
    expect(ops[2]?.where).toContain('"work_items"."deleted_at" is null');
  });

  it('reports every id as skipped when none of them qualify', async () => {
    const { caller } = makeCaller({
      replies: [[{ id: CYCLE_ID, projectId: PROJECT_ID, name: 'Sprint 14' }], [], []],
    });

    await expect(
      caller.addWorkItems({ id: CYCLE_ID, workItemIds: [FOREIGN_ITEM] }),
    ).resolves.toEqual({ cycleId: CYCLE_ID, added: [], skipped: [FOREIGN_ITEM] });
  });

  it('sets the cycle on the items rather than writing a join row', async () => {
    // An item is in at most one cycle. Modelling that as a column is what makes
    // double-booking impossible instead of merely discouraged.
    const { caller, ops } = makeCaller({
      replies: [
        [{ id: CYCLE_ID, projectId: PROJECT_ID, name: 'Sprint 14' }],
        [{ id: ITEM_A, cycleId: null }],
        [{ id: ITEM_A }],
        [],
      ],
    });

    await caller.addWorkItems({ id: CYCLE_ID, workItemIds: [ITEM_A] });

    expect(ops[2]?.kind).toBe('update');
    expect(ops[2]?.set?.cycleId).toBe(CYCLE_ID);
  });

  it('reports a cycle outside the workspace as not found before writing', async () => {
    const { caller, queriesRun } = makeCaller({ replies: [[]] });

    await expect(
      caller.addWorkItems({ id: CYCLE_ID, workItemIds: [ITEM_A] }),
    ).rejects.toMatchObject({ cause: { code: 'NOT_FOUND' } });
    expect(queriesRun()).toBe(1);
  });
});

describe('cycle.removeWorkItems', () => {
  it('only releases items that are actually in this cycle', async () => {
    // Without the `cycle_id = :id` predicate, passing an id from another sprint
    // would silently pull it out of that sprint instead.
    const { caller, ops } = makeCaller({
      replies: [[{ id: CYCLE_ID, name: 'Sprint 14', projectId: PROJECT_ID }], [{ id: ITEM_A }], []],
    });

    const result = await caller.removeWorkItems({
      id: CYCLE_ID,
      workItemIds: [ITEM_A, FOREIGN_ITEM],
    });

    expect(result).toEqual({ cycleId: CYCLE_ID, removed: [ITEM_A] });
    expect(ops[1]?.where).toMatch(/"work_items"\."cycle_id" = \$\d/);
    expect(ops[1]?.set?.cycleId).toBeNull();
  });
});

describe('cycle.create', () => {
  it('refuses a cycle that ends before it starts, without querying anything', async () => {
    const { caller, queriesRun } = makeCaller();

    await expect(
      caller.create({
        projectId: PROJECT_ID,
        name: 'Sprint 1',
        startDate: '2026-03-10',
        endDate: '2026-03-01',
      }),
    ).rejects.toMatchObject({ cause: { code: 'CONFLICT' } });
    expect(queriesRun()).toBe(0);
  });

  it('will not create a cycle in a project from another workspace', async () => {
    const { caller, queriesRun } = makeCaller({ replies: [[]] });

    await expect(
      caller.create({ projectId: OTHER_PROJECT_ID, name: 'Sprint 1' }),
    ).rejects.toMatchObject({ cause: { code: 'NOT_FOUND' } });
    expect(queriesRun()).toBe(1);
  });
});

describe('cycle.update', () => {
  it('derives completedAt from the status rather than trusting the caller', async () => {
    const { caller, ops } = makeCaller({ replies: [[{ id: CYCLE_ID }]] });

    await caller.update({ id: CYCLE_ID, status: 'completed' });
    expect(ops[0]?.set?.completedAt).toBeInstanceOf(Date);
  });

  it('clears completedAt when a cycle is reopened', async () => {
    const { caller, ops } = makeCaller({ replies: [[{ id: CYCLE_ID }]] });

    await caller.update({ id: CYCLE_ID, status: 'active' });
    expect(ops[0]?.set?.completedAt).toBeNull();
  });

  it('leaves completedAt alone when the status is not part of the update', async () => {
    const { caller, ops } = makeCaller({ replies: [[{ id: CYCLE_ID }]] });

    await caller.update({ id: CYCLE_ID, name: 'Sprint 2' });
    expect(ops[0]?.set?.completedAt).toBeUndefined();
  });
});

describe('cycle membership in a task’s history', () => {
  const EARLIER_CYCLE = uuid(54);

  it('records where an item moved from and to, by name', async () => {
    const { caller, ops } = makeCaller({
      replies: [
        [{ id: CYCLE_ID, projectId: PROJECT_ID, name: 'Sprint 14' }],
        [{ id: ITEM_A, cycleId: EARLIER_CYCLE }],
        [{ id: EARLIER_CYCLE, name: 'Sprint 13' }],
        [{ id: ITEM_A }],
        [],
      ],
    });

    await caller.addWorkItems({ id: CYCLE_ID, workItemIds: [ITEM_A] });

    const history = ops.filter((op) => op.table === 'activity_log');
    expect(history).toHaveLength(1);
    expect(history[0]?.values[0]).toMatchObject({
      entityId: ITEM_A,
      projectId: PROJECT_ID,
      action: 'work_item.cycle_changed',
      field: 'cycle',
      oldValue: 'Sprint 13',
      newValue: 'Sprint 14',
    });
  });

  it('records nothing for an item that was already in the cycle', async () => {
    const { caller, ops } = makeCaller({
      replies: [
        [{ id: CYCLE_ID, projectId: PROJECT_ID, name: 'Sprint 14' }],
        [{ id: ITEM_A, cycleId: CYCLE_ID }],
        [{ id: ITEM_A }],
      ],
    });

    await caller.addWorkItems({ id: CYCLE_ID, workItemIds: [ITEM_A] });

    expect(ops.some((op) => op.table === 'activity_log')).toBe(false);
  });

  it('records the cycle an item left', async () => {
    const { caller, ops } = makeCaller({
      replies: [[{ id: CYCLE_ID, name: 'Sprint 14', projectId: PROJECT_ID }], [{ id: ITEM_A }], []],
    });

    await caller.removeWorkItems({ id: CYCLE_ID, workItemIds: [ITEM_A] });

    const row = ops.find((op) => op.table === 'activity_log')?.values[0];
    expect(row).toMatchObject({ field: 'cycle', oldValue: 'Sprint 14', newValue: null });
  });
});
