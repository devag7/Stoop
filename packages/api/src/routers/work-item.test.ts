import { createInMemoryBus, topics } from '@sprintwire/realtime';
import type { RealtimeEvent } from '@sprintwire/realtime';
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
import { workItemRouter } from './work-item.js';

/**
 * Work items.
 *
 * Two clusters of risk. Ordering — `move` resolves a client-supplied slot into a
 * fractional position, and a stale board is the normal case, not the exception.
 * And tenancy — `update` and `delete` take an id straight off the wire, so the
 * workspace predicate in their WHERE clause is the only thing between a caller
 * and someone else's work.
 */

const ITEM_ID = uuid(10);
const NEIGHBOUR_A = uuid(11);
const NEIGHBOUR_B = uuid(12);
const STATE_TODO = uuid(20);
const STATE_DOING = uuid(21);
const OTHER_ITEM_ID = uuid(13);

/** The row `update` reads before writing, so the history can say what changed from. */
function priorRow(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Title',
    description: null,
    stateId: STATE_TODO,
    priority: 'none',
    cycleId: null,
    parentId: null,
    estimatePointId: null,
    startDate: null,
    targetDate: null,
    ...overrides,
  };
}

function makeCaller(options: Parameters<typeof createFakeDb>[0] = {}) {
  const fake = createFakeDb(options);
  const bus = createInMemoryBus();
  const announced: RealtimeEvent[] = [];
  return {
    ...fake,
    bus,
    announced,
    /** Start listening on a project's topic. Nothing is delivered before this. */
    async watch(projectId: string = PROJECT_ID) {
      await bus.subscribe(topics.project(WORKSPACE_ID, projectId), (event) => {
        announced.push(event);
      });
    },
    caller: createCallerFactory(workItemRouter)(fakeContext(fake.db, { bus })),
  };
}

describe('workItem.move', () => {
  it('lands between the two neighbours of the slot it was dropped into', async () => {
    const { caller, ops } = makeCaller({
      replies: [
        [{ id: ITEM_ID, projectId: PROJECT_ID, stateId: STATE_TODO }],
        [
          { id: NEIGHBOUR_A, sortOrder: 1024 },
          { id: NEIGHBOUR_B, sortOrder: 2048 },
        ],
        [], // the move
        [], // the activity row
      ],
    });

    await expect(caller.move({ id: ITEM_ID, stateId: STATE_DOING, index: 1 })).resolves.toEqual({
      id: ITEM_ID,
      stateId: STATE_DOING,
      sortOrder: 1536,
      rebalanced: false,
    });

    // One write for a drag, not a renumbering of the column.
    expect(ops[2]?.kind).toBe('update');
    expect(ops[2]?.set).toMatchObject({ stateId: STATE_DOING, sortOrder: 1536 });
  });

  it('reads the destination column, not the one the item is leaving', async () => {
    // A cross-column move has to be positioned among the items it is joining.
    // Querying the current column would place it against the wrong neighbours.
    const { caller, ops } = makeCaller({
      replies: [[{ id: ITEM_ID, projectId: PROJECT_ID, stateId: STATE_TODO }], [], [], []],
    });

    await caller.move({ id: ITEM_ID, stateId: STATE_DOING, index: 0 });

    const siblings = ops[1];
    expect(siblings?.params).toContain(STATE_DOING);
    expect(siblings?.params).toContain(PROJECT_ID);
    expect(siblings?.where).toContain('"work_items"."deleted_at" is null');
    expect(siblings?.where).toContain('"work_items"."archived_at" is null');
  });

  it('clamps a slot past the end of the column instead of rejecting the drag', async () => {
    // A board open in another tab is a normal source of an index that no longer
    // exists. Appending is the honest interpretation; an error is not.
    const { caller } = makeCaller({
      replies: [
        [{ id: ITEM_ID, projectId: PROJECT_ID, stateId: STATE_TODO }],
        [
          { id: NEIGHBOUR_A, sortOrder: 1024 },
          { id: NEIGHBOUR_B, sortOrder: 2048 },
        ],
        [],
        [], // the activity row
      ],
    });

    const moved = await caller.move({ id: ITEM_ID, stateId: STATE_DOING, index: 99 });

    expect(moved.sortOrder).toBe(3072);
    expect(moved.rebalanced).toBe(false);
  });

  it('does not treat the moved item as its own neighbour when reordering in place', async () => {
    // The item is still in the column it is being reordered within, so it comes
    // back in the siblings query. Counting it would shift every slot by one.
    const { caller } = makeCaller({
      replies: [
        [{ id: ITEM_ID, projectId: PROJECT_ID, stateId: STATE_TODO }],
        [
          { id: ITEM_ID, sortOrder: 1024 },
          { id: NEIGHBOUR_A, sortOrder: 2048 },
          { id: NEIGHBOUR_B, sortOrder: 3072 },
        ],
        [],
        [], // the activity row
      ],
    });

    // Slot 2 among the *other* two items means "last". Had the item counted
    // itself, slot 2 would have been between A and B, at 2560.
    const moved = await caller.move({ id: ITEM_ID, stateId: STATE_TODO, index: 2 });

    expect(moved.sortOrder).toBe(4096);
  });

  it('spreads the column again once the gap between neighbours is exhausted', async () => {
    const { caller, ops } = makeCaller({
      replies: [
        [{ id: ITEM_ID, projectId: PROJECT_ID, stateId: STATE_TODO }],
        [
          { id: NEIGHBOUR_A, sortOrder: 1 },
          { id: NEIGHBOUR_B, sortOrder: 1 + 1e-9 },
        ],
        [], // the move
        [], // rebalance: A
        [], // rebalance: the moved item
        [], // rebalance: B
        [], // the activity row
      ],
    });

    const moved = await caller.move({ id: ITEM_ID, stateId: STATE_DOING, index: 1 });

    expect(moved.rebalanced).toBe(true);

    // The spread runs after the move and preserves the order the drag produced:
    // A, then the item that was just dropped between them, then B.
    const spread = ops.slice(3, 6);
    expect(spread.map((op) => op.set?.sortOrder)).toEqual([1024, 2048, 3072]);
    expect(spread[0]?.params).toContain(NEIGHBOUR_A);
    expect(spread[1]?.params).toContain(ITEM_ID);
    expect(spread[2]?.params).toContain(NEIGHBOUR_B);
  });

  it('leaves a healthy column alone', async () => {
    const { caller, queriesRun } = makeCaller({
      replies: [
        [{ id: ITEM_ID, projectId: PROJECT_ID, stateId: STATE_TODO }],
        [
          { id: NEIGHBOUR_A, sortOrder: 1024 },
          { id: NEIGHBOUR_B, sortOrder: 2048 },
        ],
        [],
        [], // the activity row
      ],
    });

    await caller.move({ id: ITEM_ID, stateId: STATE_DOING, index: 1 });

    // Lookup, siblings, one write, one activity row. A rebalance here would be
    // N writes and N realtime broadcasts for a drag that did not need them.
    expect(queriesRun()).toBe(4);
  });

  it('will not move an item that belongs to another workspace', async () => {
    const { caller, ops } = makeCaller({ replies: [[]] });

    await expect(
      caller.move({ id: OTHER_ITEM_ID, stateId: STATE_DOING, index: 0 }),
    ).rejects.toMatchObject({ cause: { code: 'NOT_FOUND' } });

    expect(ops[0]?.params).toContain(WORKSPACE_ID);
  });
});

describe('workItem.create', () => {
  it('claims the project sequence with the update itself rather than reading it first', async () => {
    // Two concurrent creates that both read `work_item_sequence` and then wrote
    // it back would collide on the (project, sequence) unique index.
    const { caller, ops } = makeCaller({
      replies: [
        [{ sequence: 42, key: 'ENG' }],
        [{ id: STATE_TODO }],
        [],
        [{ id: ITEM_ID, sequence: 42 }],
        [],
      ],
    });

    await expect(caller.create({ projectId: PROJECT_ID, title: 'Ship it' })).resolves.toEqual({
      id: ITEM_ID,
      identifier: 'ENG-42',
    });

    // The claim is the first thing that happens, and it is a write: nothing
    // reads the counter before the UPDATE that increments it.
    expect(ops[0]?.kind).toBe('update');
    expect(ops[0]?.table).toBe('projects');

    const claim = String(ops[0]?.set?.workItemSequence);
    expect(claim).toContain('"projects"."work_item_sequence"');
    expect(claim).toMatch(/\+ 1\s*$/);
  });

  it('corrects a counter that has fallen behind the numbers already in use', async () => {
    // A restore, an import, or re-running the seed against a used database left
    // the counter below the highest sequence — and every create after that
    // claimed a taken number and failed on the unique index until somebody ran
    // SQL. The claim now takes the real maximum into account.
    const { caller, ops } = makeCaller({
      replies: [
        [{ sequence: 20, key: 'ENG' }],
        [{ id: STATE_TODO }],
        [],
        [{ id: ITEM_ID, sequence: 20 }],
        [],
      ],
    });

    await caller.create({ projectId: PROJECT_ID, title: 'After a restore' });

    const claim = String(ops[0]?.set?.workItemSequence);
    expect(claim).toContain('greatest(');
    expect(claim).toContain('max(');
    expect(claim).toContain('"work_items"."sequence"');
  });

  it('stores the claimed sequence on the item, so the identifier and the row agree', async () => {
    const { caller, ops } = makeCaller({
      replies: [
        [{ sequence: 7, key: 'DS' }],
        [{ id: STATE_TODO }],
        [{ sortOrder: 3072 }],
        [{ id: ITEM_ID, sequence: 7 }],
        [],
      ],
    });

    const created = await caller.create({ projectId: PROJECT_ID, title: 'Ship it' });

    expect(created.identifier).toBe('DS-7');
    expect(ops[3]?.values[0]).toMatchObject({
      sequence: 7,
      stateId: STATE_TODO,
      workspaceId: WORKSPACE_ID,
      // Appended a full step past the current last card in the column.
      sortOrder: 4096,
    });
  });

  it('falls back to the project default state when the caller does not name one', async () => {
    const { caller, ops } = makeCaller({
      replies: [
        [{ sequence: 1, key: 'ENG' }],
        [{ id: STATE_TODO }],
        [],
        [{ id: ITEM_ID, sequence: 1 }],
        [],
      ],
    });

    await caller.create({ projectId: PROJECT_ID, title: 'Ship it' });

    expect(ops[1]?.table).toBe('states');
    expect(ops[1]?.where).toContain('"states"."is_default" = ');
    expect(ops[3]?.values[0]?.stateId).toBe(STATE_TODO);
  });

  it('records the creation in the item history, inside the same transaction', async () => {
    const { caller, ops } = makeCaller({
      replies: [
        [{ sequence: 3, key: 'ENG' }],
        [{ id: STATE_TODO }],
        [],
        [{ id: ITEM_ID, sequence: 3 }],
        [],
      ],
    });

    await caller.create({ projectId: PROJECT_ID, title: 'Ship it' });

    expect(ops[4]?.kind).toBe('insert');
    expect(ops[4]?.table).toBe('activity_log');
    expect(ops[4]?.values[0]).toMatchObject({
      entityType: 'work_item',
      entityId: ITEM_ID,
      projectId: PROJECT_ID,
      action: 'work_item.created',
    });
  });

  it('reports a project outside the workspace as not found, before inserting anything', async () => {
    const { caller, queriesRun } = makeCaller({ replies: [[]] });

    await expect(
      caller.create({ projectId: OTHER_PROJECT_ID, title: 'Ship it' }),
    ).rejects.toMatchObject({ cause: { code: 'NOT_FOUND' } });

    expect(queriesRun()).toBe(1);
  });
});

describe('workItem.update', () => {
  it('refuses to make a work item its own parent', async () => {
    // A self-parent is a one-node cycle: every tree walk over it never
    // terminates, and nothing downstream re-checks.
    const { caller, queriesRun } = makeCaller();

    await expect(caller.update({ id: ITEM_ID, parentId: ITEM_ID })).rejects.toMatchObject({
      cause: { code: 'CONFLICT' },
    });
    await expect(caller.update({ id: ITEM_ID, parentId: ITEM_ID })).rejects.toThrow(
      /cannot be its own parent/,
    );

    expect(queriesRun()).toBe(0);
  });

  it('allows a different parent', async () => {
    // `projectId` is selected because the update announces itself on the
    // board's topic, and the fake refuses a fixture missing a selected column.
    const { caller, ops } = makeCaller({
      replies: [[priorRow()], [{ id: ITEM_ID, projectId: PROJECT_ID }], []],
    });

    await expect(caller.update({ id: ITEM_ID, parentId: NEIGHBOUR_A })).resolves.toEqual({
      id: ITEM_ID,
    });
    expect(ops[1]?.set?.parentId).toBe(NEIGHBOUR_A);
  });

  it('records what each changed field was before, and skips fields sent unchanged', async () => {
    // A details panel saves on blur, so a title that was focused and left alone
    // arrives with its current value. That is not a change and must not bury
    // the real ones in the history.
    const { caller, ops } = makeCaller({
      replies: [
        [priorRow({ title: 'Ship it', priority: 'low' })],
        [{ id: ITEM_ID, projectId: PROJECT_ID }],
        [],
      ],
    });

    await caller.update({ id: ITEM_ID, title: 'Ship it', priority: 'high' });

    const history = ops.filter((op) => op.table === 'activity_log');
    expect(history).toHaveLength(1);
    expect(history[0]?.values[0]).toMatchObject({
      action: 'work_item.updated',
      field: 'priority',
      oldValue: 'low',
      newValue: 'high',
    });
  });

  it('says a description changed without copying the text into the history', async () => {
    const { caller, ops } = makeCaller({
      replies: [
        [priorRow({ description: 'old words' })],
        [{ id: ITEM_ID, projectId: PROJECT_ID }],
        [],
      ],
    });

    await caller.update({ id: ITEM_ID, description: 'new words' });

    const row = ops.find((op) => op.table === 'activity_log')?.values[0];
    expect(row).toMatchObject({ field: 'description' });
    expect(row).not.toHaveProperty('oldValue');
    expect(row).not.toHaveProperty('newValue');
  });

  it('will not touch an item in another workspace', async () => {
    const { caller, ops } = makeCaller({ replies: [[]] });

    await expect(caller.update({ id: OTHER_ITEM_ID, title: 'Renamed' })).rejects.toMatchObject({
      cause: { code: 'NOT_FOUND' },
    });

    // The id alone is not the predicate — the caller's workspace is part of it,
    // which is what turns a cross-tenant id into "not found" instead of a write.
    expect(ops[0]?.params).toContain(WORKSPACE_ID);
    expect(ops[0]?.params).toContain(OTHER_ITEM_ID);
    expect(ops[0]?.where).toContain('"work_items"."deleted_at" is null');
  });
});

describe('workItem.delete', () => {
  it('will not touch an item in another workspace', async () => {
    const { caller, ops } = makeCaller({ replies: [[]] });

    await expect(caller.delete({ id: OTHER_ITEM_ID })).rejects.toMatchObject({
      cause: { code: 'NOT_FOUND' },
    });
    expect(ops[0]?.params).toContain(WORKSPACE_ID);
  });

  it('soft-deletes, so comments and history survive the row leaving the board', async () => {
    const { caller, ops } = makeCaller({
      replies: [[{ id: ITEM_ID, projectId: PROJECT_ID }], []],
    });

    await expect(caller.delete({ id: ITEM_ID })).resolves.toEqual({ id: ITEM_ID });

    expect(ops[0]?.kind).toBe('update');
    expect(ops[0]?.set?.deletedAt).toBeInstanceOf(Date);
    expect(ops[1]?.table).toBe('activity_log');
    expect(ops[1]?.values[0]).toMatchObject({ action: 'work_item.deleted' });
  });

  it('is idempotent-safe: an already-deleted item is not deleted twice', async () => {
    const { caller, ops } = makeCaller({ replies: [[]] });

    await expect(caller.delete({ id: ITEM_ID })).rejects.toMatchObject({
      cause: { code: 'NOT_FOUND' },
    });
    expect(ops[0]?.where).toContain('"work_items"."deleted_at" is null');
  });
});

/**
 * What a move tells everyone else.
 *
 * A board that has to be reloaded to show a teammate's drag is the thing Phase 2
 * exists to remove, so `move` announcing its result is a feature, not plumbing —
 * and announcing one that did not happen is worse than announcing nothing, since
 * every other client would draw a card where it is not.
 */
describe('workItem.move announcements', () => {
  it('announces the move on the project it happened in', async () => {
    const harness = makeCaller({
      replies: [
        [{ id: ITEM_ID, projectId: PROJECT_ID, stateId: STATE_TODO }],
        [
          { id: NEIGHBOUR_A, sortOrder: 1024 },
          { id: NEIGHBOUR_B, sortOrder: 3072 },
        ],
        [], // the move
        [], // the activity row
      ],
    });
    await harness.watch();

    await harness.caller.move({ id: ITEM_ID, stateId: STATE_DOING, index: 1 });

    expect(harness.announced).toHaveLength(1);
    expect(harness.announced[0]).toMatchObject({
      type: 'workItem.moved',
      seq: 1,
      payload: { id: ITEM_ID, projectId: PROJECT_ID, stateId: STATE_DOING },
    });
  });

  it('announces nothing when the item is not in this workspace', async () => {
    // The tenancy predicate is what refuses it, and the announcement has to be
    // refused with it — a topic is public to everyone in the workspace that owns
    // it, so publishing here would be a leak, not just a wrong redraw.
    const harness = makeCaller({ replies: [[]] });
    await harness.watch();

    await expect(
      harness.caller.move({ id: ITEM_ID, stateId: STATE_DOING, index: 0 }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    expect(harness.announced).toEqual([]);
    expect(harness.seq()).toBe(0);
  });

  it('leaves the counter alone for a read', async () => {
    const harness = makeCaller({ replies: [[]] });
    await harness.caller.list({ projectId: PROJECT_ID });
    expect(harness.seq()).toBe(0);
  });
});

describe('workItem.list filters', () => {
  it('builds an assignee filter Postgres can actually run', async () => {
    /**
     * This filter had been in the input schema since the list was written, with
     * nothing in the product calling it — so a query that could not execute
     * looked exactly like a query nobody used. It emitted
     * `user_id = ANY($2)`, because drizzle interpolates a JavaScript array as a
     * comma-separated parameter list: one id handed Postgres a bare uuid where
     * it wanted an array literal, and two produced a syntax error.
     *
     * Asserted on the generated SQL rather than on the result, because the
     * result of a query that throws is an exception either way and does not say
     * which shape was wrong.
     */
    const { caller, ops } = makeCaller({ replies: [[], [], [], [], []] });
    await caller.list({ assigneeIds: [uuid(50), uuid(51)] });

    const where = ops[0]?.where ?? '';
    expect(where).toContain('work_item_assignees');
    expect(where).not.toContain('ANY(');
    expect(where).toContain('in (');
    expect(ops[0]?.params).toContain(uuid(50));
    expect(ops[0]?.params).toContain(uuid(51));
  });

  it('narrows in the database rather than in the client', async () => {
    // A filter applied after the fetch would make the column counts "true of
    // the first two hundred" rather than true.
    const { caller, ops } = makeCaller({ replies: [[], [], [], [], []] });
    await caller.list({ priorities: ['urgent'], search: 'gateway' });

    expect(ops[0]?.where).toContain('priority');
    expect(ops[0]?.where).toContain('websearch_to_tsquery');
  });
});
