import { describe, expect, it } from 'vitest';

import { WORKSPACE_ID, createFakeDb, fakeContext, uuid } from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { relationRouter } from './relation.js';

/**
 * Links between work items.
 *
 * The whole design rests on one decision: `blocks` and `blocked_by` are the
 * same fact from two ends, so a relation is stored once and the inverse is
 * produced on read. Every test here is a way that could go wrong — two rows
 * for one fact, a link that exists from one end and not the other, or a
 * removal that works in one direction and 404s in the other.
 */

const ITEM_A = uuid(80);
const ITEM_B = uuid(81);
const RELATION_ID = uuid(82);

function makeCaller(replies: readonly (readonly Record<string, unknown>[])[] = []) {
  const fake = createFakeDb({ role: 'member', replies });
  return { ...fake, caller: createCallerFactory(relationRouter)(fakeContext(fake.db)) };
}

/** What the second query in `list` projects for the far end. */
const RELATED = [
  { id: ITEM_B, title: 'Ship the importer', sequence: 12, projectKey: 'PLT', stateId: null },
];

/** Both items resolve — what `reachableItems` asks for. */
const PROJECT_ID = uuid(83);
const BOTH_REACHABLE = [
  { id: ITEM_A, projectId: PROJECT_ID },
  { id: ITEM_B, projectId: PROJECT_ID },
];

describe('storing a relation', () => {
  it('stores blocks as given', async () => {
    const { caller, ops } = makeCaller([BOTH_REACHABLE, [{ id: RELATION_ID }]]);
    await caller.add({ sourceId: ITEM_A, targetId: ITEM_B, relationType: 'blocks' });

    const insert = ops.find((op) => op.kind === 'insert');
    expect(insert?.values[0]).toMatchObject({
      sourceId: ITEM_A,
      targetId: ITEM_B,
      relationType: 'blocks',
    });
  });

  it('stores blocked_by as the inverse, with the ends swapped', async () => {
    // The point of the whole file. Two rows for one fact is two rows that have
    // to agree forever, and the first path that writes one without the other
    // leaves A blocking B while B is blocked by nothing.
    const { caller, ops } = makeCaller([BOTH_REACHABLE, [{ id: RELATION_ID }]]);
    await caller.add({ sourceId: ITEM_A, targetId: ITEM_B, relationType: 'blocked_by' });

    const insert = ops.find((op) => op.kind === 'insert');
    expect(insert?.values[0]).toMatchObject({
      sourceId: ITEM_B,
      targetId: ITEM_A,
      relationType: 'blocks',
    });
  });

  it('leaves a symmetric relation’s ends alone', async () => {
    // Swapping `relates_to` would make two identical requests produce two
    // different rows, and the unique triple would not catch it.
    const { caller, ops } = makeCaller([BOTH_REACHABLE, [{ id: RELATION_ID }]]);
    await caller.add({ sourceId: ITEM_A, targetId: ITEM_B, relationType: 'relates_to' });

    const insert = ops.find((op) => op.kind === 'insert');
    expect(insert?.values[0]).toMatchObject({ sourceId: ITEM_A, targetId: ITEM_B });
  });

  it('refuses an item relating to itself before it reaches the database', async () => {
    // There is a check constraint too. Failing at the edge names the argument;
    // failing in Postgres names a constraint the caller has never heard of.
    const { caller } = makeCaller([]);
    await expect(
      caller.add({ sourceId: ITEM_A, targetId: ITEM_A, relationType: 'blocks' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('refuses an item from another workspace as the target', async () => {
    // The shape this exists for: a relation carries a *second* id, and tenancy
    // is never inferred from an id. Only one of the two resolves here.
    const { caller } = makeCaller([[{ id: ITEM_A, projectId: PROJECT_ID }]]);
    await expect(
      caller.add({ sourceId: ITEM_A, targetId: ITEM_B, relationType: 'blocks' }),
    ).rejects.toMatchObject({ cause: { code: 'NOT_FOUND' } });
  });

  it('names the workspace on the row it writes', async () => {
    const { caller, ops } = makeCaller([BOTH_REACHABLE, [{ id: RELATION_ID }]]);
    await caller.add({ sourceId: ITEM_A, targetId: ITEM_B, relationType: 'blocks' });

    const insert = ops.find((op) => op.kind === 'insert');
    expect(insert?.values[0]).toMatchObject({ workspaceId: WORKSPACE_ID });
  });

  it('treats asking twice as the state the caller wanted', async () => {
    // The triple is unique. A second identical request is not an error worth
    // failing over — it is a caller describing the world they already have.
    const { caller, ops } = makeCaller([BOTH_REACHABLE, []]);
    const result = await caller.add({
      sourceId: ITEM_A,
      targetId: ITEM_B,
      relationType: 'blocks',
    });

    expect(ops.find((op) => op.kind === 'insert')?.onConflict).toBeTruthy();
    expect(result.created).toBe(false);
  });
});

describe('reading relations back', () => {
  it('answers from the given item’s point of view, not the row’s', async () => {
    // Stored as "B blocks A". Asked from A, the answer is "blocked_by" — the
    // item's own page asks what its relationship to the other thing is, and
    // the stored direction answers the opposite question half the time.
    const { caller } = makeCaller([
      [
        {
          id: RELATION_ID,
          sourceId: ITEM_B,
          targetId: ITEM_A,
          relationType: 'blocks',
          createdAt: new Date('2026-01-01'),
        },
      ],
      RELATED,
    ]);

    const { relations } = await caller.list({ workItemId: ITEM_A });
    expect(relations[0]).toMatchObject({
      relatedItemId: ITEM_B,
      relationType: 'blocked_by',
      relatedIdentifier: 'PLT-12',
      relatedTitle: 'Ship the importer',
    });
  });

  it('leaves an outgoing relation as stored', async () => {
    const { caller } = makeCaller([
      [
        {
          id: RELATION_ID,
          sourceId: ITEM_A,
          targetId: ITEM_B,
          relationType: 'blocks',
          createdAt: new Date('2026-01-01'),
        },
      ],
      RELATED,
    ]);

    const { relations } = await caller.list({ workItemId: ITEM_A });
    expect(relations[0]).toMatchObject({ relatedItemId: ITEM_B, relationType: 'blocks' });
  });

  it('reads a symmetric relation the same way from either end', async () => {
    const row = {
      id: RELATION_ID,
      sourceId: ITEM_B,
      targetId: ITEM_A,
      relationType: 'relates_to',
      createdAt: new Date('2026-01-01'),
    };
    const { caller } = makeCaller([[row], RELATED]);
    const { relations } = await caller.list({ workItemId: ITEM_A });
    expect(relations[0]?.relationType).toBe('relates_to');
  });

  it('drops a relation whose other end has been deleted', async () => {
    // The row survives the soft delete on purpose — restoring the item
    // restores the link — but an id with no title is nothing a page can draw.
    const { caller } = makeCaller([
      [
        {
          id: RELATION_ID,
          sourceId: ITEM_A,
          targetId: ITEM_B,
          relationType: 'blocks',
          createdAt: new Date('2026-01-01'),
        },
      ],
      [],
    ]);

    const { relations } = await caller.list({ workItemId: ITEM_A });
    expect(relations).toEqual([]);
  });

  it('looks at both columns, so a link stored from the far end is still found', async () => {
    const { caller, ops } = makeCaller([[]]);
    await caller.list({ workItemId: ITEM_A });
    expect(ops[0]?.where).toContain('source_id');
    expect(ops[0]?.where).toContain('target_id');
  });
});

describe('removing a relation', () => {
  it('canonicalises the request, so it works from either end', async () => {
    // A caller who read `list` from the target's side never saw the stored
    // direction. Without this, remove would work from one end and 404 from the
    // other for the same link.
    const { caller, ops } = makeCaller([BOTH_REACHABLE, [{ id: RELATION_ID }]]);
    await caller.remove({ sourceId: ITEM_A, targetId: ITEM_B, relationType: 'blocked_by' });

    const del = ops.find((op) => op.kind === 'delete');
    expect(del?.params).toContain(ITEM_B);
    expect(del?.params).toContain(ITEM_A);
  });

  it('says so when there was nothing to remove', async () => {
    const { caller } = makeCaller([BOTH_REACHABLE, []]);
    await expect(
      caller.remove({ sourceId: ITEM_A, targetId: ITEM_B, relationType: 'blocks' }),
    ).rejects.toMatchObject({ cause: { code: 'NOT_FOUND' } });
  });
});
