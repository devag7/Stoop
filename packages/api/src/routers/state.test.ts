import { describe, expect, it } from 'vitest';
import { PROJECT_ID, WORKSPACE_ID, createFakeDb, fakeContext, uuid } from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { stateRouter } from './state.js';

/**
 * Workflow states.
 *
 * `delete` carries two refusals, and both exist because the alternative is
 * unrecoverable rather than merely annoying: deleting a state that still holds
 * work items hits an `ON DELETE RESTRICT` foreign key (a raw constraint
 * violation nobody can act on), and deleting the project default leaves newly
 * created work items with nowhere to go.
 *
 * `reorder` is the board's column drag. It has to work both within a group and
 * across groups, and it has to survive an index from a stale client.
 */

const STATE_ID = uuid(30);
const OTHER_STATE_A = uuid(31);
const OTHER_STATE_B = uuid(32);

function makeCaller(options: Parameters<typeof createFakeDb>[0] = {}) {
  const fake = createFakeDb(options);
  return { ...fake, caller: createCallerFactory(stateRouter)(fakeContext(fake.db)) };
}

describe('state.delete', () => {
  it('refuses while work items still reference it, and says how many', async () => {
    const { caller, queriesRun } = makeCaller({
      replies: [[{ id: STATE_ID, name: 'In Review', isDefault: false }], [{ items: 3 }]],
    });

    const attempt = caller.delete({ id: STATE_ID });

    await expect(attempt).rejects.toMatchObject({
      cause: {
        code: 'CONFLICT',
        details: { reason: 'state_not_empty', workItemCount: 3, stateId: STATE_ID },
      },
    });
    await expect(attempt).rejects.toThrow(/still has 3 work items in it/);

    // The delete was never attempted, so the FK never got the chance to fail.
    expect(queriesRun()).toBe(2);
  });

  it('uses the singular when exactly one item is in the way', async () => {
    const { caller } = makeCaller({
      replies: [[{ id: STATE_ID, name: 'In Review', isDefault: false }], [{ items: 1 }]],
    });

    await expect(caller.delete({ id: STATE_ID })).rejects.toThrow(/still has 1 work item in it/);
  });

  it('refuses to delete the project default, before it even counts the items', async () => {
    // Order matters: an empty default state is still undeletable, because the
    // project would be left unable to place a new work item.
    const { caller, queriesRun } = makeCaller({
      replies: [[{ id: STATE_ID, name: 'Todo', isDefault: true }]],
    });

    await expect(caller.delete({ id: STATE_ID })).rejects.toMatchObject({
      cause: { code: 'CONFLICT', details: { reason: 'default_state', stateId: STATE_ID } },
    });
    expect(queriesRun()).toBe(1);
  });

  it('counts only live work items in this workspace', async () => {
    const { caller, ops } = makeCaller({
      replies: [[{ id: STATE_ID, name: 'In Review', isDefault: false }], [{ items: 0 }], []],
    });

    await caller.delete({ id: STATE_ID });

    expect(ops[1]?.table).toBe('work_items');
    expect(ops[1]?.where).toContain('"work_items"."deleted_at" is null');
    expect(ops[1]?.params).toContain(WORKSPACE_ID);
    expect(ops[1]?.params).toContain(STATE_ID);
  });

  it('really deletes once the column is empty — a state carries no history', async () => {
    const { caller, ops } = makeCaller({
      replies: [[{ id: STATE_ID, name: 'In Review', isDefault: false }], [{ items: 0 }], []],
    });

    await expect(caller.delete({ id: STATE_ID })).resolves.toEqual({ id: STATE_ID });
    expect(ops[2]?.kind).toBe('delete');
  });

  it('reports a state outside the workspace as not found', async () => {
    const { caller, ops } = makeCaller({ replies: [[]] });

    await expect(caller.delete({ id: STATE_ID })).rejects.toMatchObject({
      cause: { code: 'NOT_FOUND' },
    });
    expect(ops[0]?.params).toContain(WORKSPACE_ID);
  });
});

describe('state.reorder', () => {
  it('slots a column between its new neighbours without touching the others', async () => {
    const { caller, ops, queriesRun } = makeCaller({
      replies: [
        [{ id: STATE_ID, projectId: PROJECT_ID, group: 'started' }],
        [
          { id: OTHER_STATE_A, sortOrder: 1024 },
          { id: OTHER_STATE_B, sortOrder: 2048 },
        ],
        [],
      ],
    });

    await expect(caller.reorder({ id: STATE_ID, index: 1 })).resolves.toEqual({
      id: STATE_ID,
      group: 'started',
      position: 1536,
      rebalanced: false,
    });

    expect(queriesRun()).toBe(3);
    expect(ops[2]?.set).toMatchObject({ position: 1536, group: 'started' });
  });

  it('positions a cross-group move among the destination group, not the old one', async () => {
    // Position is scoped to the group, so a state arriving in `completed` has
    // to be numbered against the states already there.
    const { caller, ops } = makeCaller({
      replies: [
        [{ id: STATE_ID, projectId: PROJECT_ID, group: 'started' }],
        [{ id: OTHER_STATE_A, sortOrder: 1024 }],
        [],
      ],
    });

    const moved = await caller.reorder({ id: STATE_ID, index: 0, group: 'completed' });

    expect(moved.group).toBe('completed');
    expect(moved.position).toBe(0); // prepended, one step below 1024
    expect(ops[1]?.params).toContain('completed');
    expect(ops[1]?.params).toContain(PROJECT_ID);
    expect(ops[2]?.set?.group).toBe('completed');
  });

  it('does not count the state being moved among its own neighbours', async () => {
    const { caller } = makeCaller({
      replies: [
        [{ id: STATE_ID, projectId: PROJECT_ID, group: 'started' }],
        [
          { id: STATE_ID, sortOrder: 1024 },
          { id: OTHER_STATE_A, sortOrder: 2048 },
        ],
        [],
      ],
    });

    // Slot 1 among the *other* state means "after it".
    await expect(caller.reorder({ id: STATE_ID, index: 1 })).resolves.toMatchObject({
      position: 3072,
    });
  });

  it('clamps an index past the end of the group', async () => {
    const { caller } = makeCaller({
      replies: [
        [{ id: STATE_ID, projectId: PROJECT_ID, group: 'started' }],
        [{ id: OTHER_STATE_A, sortOrder: 1024 }],
        [],
      ],
    });

    await expect(caller.reorder({ id: STATE_ID, index: 40 })).resolves.toMatchObject({
      position: 2048,
      rebalanced: false,
    });
  });

  it('spreads the group again once two columns are too close to subdivide', async () => {
    const { caller, ops } = makeCaller({
      replies: [
        [{ id: STATE_ID, projectId: PROJECT_ID, group: 'started' }],
        [
          { id: OTHER_STATE_A, sortOrder: 4 },
          { id: OTHER_STATE_B, sortOrder: 4 + 1e-9 },
        ],
        [], // the move
        [], // spread: A
        [], // spread: the moved state
        [], // spread: B
      ],
    });

    const moved = await caller.reorder({ id: STATE_ID, index: 1 });

    expect(moved.rebalanced).toBe(true);
    expect(ops.slice(3).map((op) => op.set?.position)).toEqual([1024, 2048, 3072]);
    expect(ops[4]?.params).toContain(STATE_ID);
  });
});

describe('exactly one default per project', () => {
  it('clears the previous default in the same transaction that sets the new one', async () => {
    const { caller, ops } = makeCaller({
      replies: [
        [{ id: PROJECT_ID }], // the project
        [], // no name clash
        [], // no state to sort after
        [], // clearDefault
        [{ id: STATE_ID, name: 'Ready', position: 1024 }],
      ],
    });

    await caller.create({
      projectId: PROJECT_ID,
      name: 'Ready',
      group: 'unstarted',
      isDefault: true,
    });

    const cleared = ops[3];
    expect(cleared?.kind).toBe('update');
    expect(cleared?.set?.isDefault).toBe(false);
    expect(cleared?.params).toContain(PROJECT_ID);
    expect(ops[4]?.values[0]?.isDefault).toBe(true);
  });

  it('does not disturb the current default when the new state is not one', async () => {
    const { caller, ops, queriesRun } = makeCaller({
      replies: [[{ id: PROJECT_ID }], [], [], [{ id: STATE_ID, name: 'Ready', position: 1024 }]],
    });

    await caller.create({ projectId: PROJECT_ID, name: 'Ready', group: 'unstarted' });

    expect(queriesRun()).toBe(4);
    expect(ops.every((op) => op.set?.isDefault !== false)).toBe(true);
  });

  it('refuses a second state with the same name in one project', async () => {
    const { caller, queriesRun } = makeCaller({
      replies: [[{ id: PROJECT_ID }], [{ id: OTHER_STATE_A }]],
    });

    await expect(
      caller.create({ projectId: PROJECT_ID, name: 'Todo', group: 'unstarted' }),
    ).rejects.toMatchObject({ cause: { code: 'CONFLICT', details: { name: 'Todo' } } });
    expect(queriesRun()).toBe(2);
  });
});
