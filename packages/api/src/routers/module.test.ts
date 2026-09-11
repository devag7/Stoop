import { describe, expect, it } from 'vitest';
import { PROJECT_ID, WORKSPACE_ID, createFakeDb, fakeContext, uuid } from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { moduleRouter } from './module.js';

/**
 * Modules.
 *
 * Same scoping question as cycles, different cardinality: membership is a join
 * table, so `addWorkItems` resolves the ids against the module's own project
 * *before* inserting. Doing it the other way round — insert and let the foreign
 * key complain — fails halfway through a batch, having already written part of
 * it, and reports a constraint name rather than which id was wrong.
 */

const MODULE_ID = uuid(60);
const ITEM_A = uuid(61);
const ITEM_B = uuid(62);
const FOREIGN_ITEM = uuid(63);

function makeCaller(options: Parameters<typeof createFakeDb>[0] = {}) {
  const fake = createFakeDb(options);
  return { ...fake, caller: createCallerFactory(moduleRouter)(fakeContext(fake.db)) };
}

describe('module.addWorkItems', () => {
  it('resolves the ids against the module’s project before writing anything', async () => {
    const { caller, ops } = makeCaller({
      replies: [
        [{ id: MODULE_ID, projectId: PROJECT_ID, name: 'Billing' }],
        [{ id: ITEM_A }, { id: ITEM_B }], // the eligible ids
        [], // the insert
      ],
    });

    const result = await caller.addWorkItems({
      id: MODULE_ID,
      workItemIds: [ITEM_A, ITEM_B, FOREIGN_ITEM],
    });

    expect(result).toEqual({
      moduleId: MODULE_ID,
      added: [ITEM_A, ITEM_B],
      skipped: [FOREIGN_ITEM],
    });

    const eligibility = ops[1];
    expect(eligibility?.kind).toBe('select');
    expect(eligibility?.table).toBe('work_items');
    expect(eligibility?.params).toContain(PROJECT_ID);
    expect(eligibility?.params).toContain(WORKSPACE_ID);
    expect(eligibility?.where).toContain('"work_items"."deleted_at" is null');
  });

  it('writes one membership row per eligible item and no more', async () => {
    const { caller, ops } = makeCaller({
      replies: [[{ id: MODULE_ID, projectId: PROJECT_ID, name: 'Billing' }], [{ id: ITEM_A }], []],
    });

    await caller.addWorkItems({ id: MODULE_ID, workItemIds: [ITEM_A, FOREIGN_ITEM] });

    expect(ops[2]?.kind).toBe('insert');
    expect(ops[2]?.values).toEqual([
      { workspaceId: WORKSPACE_ID, workItemId: ITEM_A, moduleId: MODULE_ID },
    ]);
  });

  it('treats an item already in the module as a no-op rather than an error', async () => {
    // The caller asked for a state ("these items are in this module"), not for
    // a transition, so re-adding is success.
    const { caller, ops } = makeCaller({
      replies: [[{ id: MODULE_ID, projectId: PROJECT_ID, name: 'Billing' }], [{ id: ITEM_A }], []],
    });

    await caller.addWorkItems({ id: MODULE_ID, workItemIds: [ITEM_A] });

    expect(ops[2]?.onConflict).toBe('nothing');
  });

  it('issues no insert at all when nothing qualifies', async () => {
    const { caller, queriesRun } = makeCaller({
      replies: [[{ id: MODULE_ID, projectId: PROJECT_ID, name: 'Billing' }], []],
    });

    await expect(
      caller.addWorkItems({ id: MODULE_ID, workItemIds: [FOREIGN_ITEM] }),
    ).resolves.toEqual({ moduleId: MODULE_ID, added: [], skipped: [FOREIGN_ITEM] });

    expect(queriesRun()).toBe(2);
  });

  it('reports a module outside the workspace as not found before resolving ids', async () => {
    const { caller, queriesRun } = makeCaller({ replies: [[]] });

    await expect(
      caller.addWorkItems({ id: MODULE_ID, workItemIds: [ITEM_A] }),
    ).rejects.toMatchObject({ cause: { code: 'NOT_FOUND' } });
    expect(queriesRun()).toBe(1);
  });
});

describe('module.removeWorkItems', () => {
  it('removes membership only from this module, in this workspace', async () => {
    const { caller, ops } = makeCaller({
      replies: [
        [{ id: MODULE_ID, name: 'Billing', projectId: PROJECT_ID }],
        [{ workItemId: ITEM_A }],
        [],
      ],
    });

    const result = await caller.removeWorkItems({
      id: MODULE_ID,
      workItemIds: [ITEM_A, FOREIGN_ITEM],
    });

    expect(result).toEqual({ moduleId: MODULE_ID, removed: [ITEM_A] });

    const removal = ops[1];
    expect(removal?.kind).toBe('delete');
    expect(removal?.table).toBe('work_item_modules');
    expect(removal?.params).toContain(MODULE_ID);
    expect(removal?.params).toContain(WORKSPACE_ID);
    // The work items themselves are untouched — only the grouping is.
    expect(ops.some((op) => op.table === 'work_items')).toBe(false);
  });

  it('reports a module outside the workspace as not found', async () => {
    const { caller, queriesRun } = makeCaller({ replies: [[]] });

    await expect(
      caller.removeWorkItems({ id: MODULE_ID, workItemIds: [ITEM_A] }),
    ).rejects.toMatchObject({ cause: { code: 'NOT_FOUND' } });
    expect(queriesRun()).toBe(1);
  });
});

describe('module.delete', () => {
  it('soft-deletes the module but hard-deletes its membership rows', async () => {
    // The membership rows carry no history of their own; keeping them would
    // leave them pointing at a module nothing can show.
    const { caller, ops } = makeCaller({ replies: [[{ id: MODULE_ID }], []] });

    await expect(caller.delete({ id: MODULE_ID })).resolves.toEqual({ id: MODULE_ID });

    expect(ops[0]?.kind).toBe('update');
    expect(ops[0]?.set?.deletedAt).toBeInstanceOf(Date);
    expect(ops[1]?.kind).toBe('delete');
    expect(ops[1]?.table).toBe('work_item_modules');
    expect(ops[1]?.params).toContain(MODULE_ID);
  });

  it('does not delete membership rows when the module was not found', async () => {
    const { caller, queriesRun } = makeCaller({ replies: [[]] });

    await expect(caller.delete({ id: MODULE_ID })).rejects.toMatchObject({
      cause: { code: 'NOT_FOUND' },
    });
    expect(queriesRun()).toBe(1);
  });
});

describe('module.create', () => {
  it('refuses a module due before it starts, without querying anything', async () => {
    const { caller, queriesRun } = makeCaller();

    await expect(
      caller.create({
        projectId: PROJECT_ID,
        name: 'Billing',
        startDate: '2026-04-01',
        targetDate: '2026-03-01',
      }),
    ).rejects.toMatchObject({ cause: { code: 'CONFLICT' } });
    expect(queriesRun()).toBe(0);
  });
});

describe('module membership in a task’s history', () => {
  it('records only the items the insert actually added', async () => {
    const { caller, ops } = makeCaller({
      replies: [
        [{ id: MODULE_ID, projectId: PROJECT_ID, name: 'Billing' }],
        [{ id: ITEM_A }, { id: ITEM_B }],
        [{ workItemId: ITEM_A }], // ITEM_B was already in the module
        [],
      ],
    });

    await caller.addWorkItems({ id: MODULE_ID, workItemIds: [ITEM_A, ITEM_B] });

    const history = ops.filter((op) => op.table === 'activity_log');
    expect(history).toHaveLength(1);
    expect(history[0]?.values[0]).toMatchObject({
      entityId: ITEM_A,
      action: 'work_item.module_added',
      field: 'modules',
      newValue: 'Billing',
    });
  });

  it('records the module an item left, by name', async () => {
    const { caller, ops } = makeCaller({
      replies: [
        [{ id: MODULE_ID, name: 'Billing', projectId: PROJECT_ID }],
        [{ workItemId: ITEM_A }],
        [],
      ],
    });

    await caller.removeWorkItems({ id: MODULE_ID, workItemIds: [ITEM_A] });

    const row = ops.find((op) => op.table === 'activity_log')?.values[0];
    expect(row).toMatchObject({ action: 'work_item.module_removed', oldValue: 'Billing' });
  });
});
