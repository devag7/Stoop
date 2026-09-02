import { describe, expect, it } from 'vitest';
import type { Context } from '../context.js';
import { createCallerFactory } from '../trpc.js';
import { estimateRouter } from './estimate.js';

/**
 * The estimate delete-guard.
 *
 * `work_items.estimate_point_id` is `ON DELETE SET NULL`. Without the check
 * these tests protect, deleting a scale does not fail — it silently empties the
 * estimate on every work item that used it, with no error, no record of which
 * items changed, and no way to reconstruct the sizes afterwards. That is the
 * worst kind of bug: the operation appears to succeed.
 */

// Real UUIDs: the scope is cast to `uuid` by the policies, and the choke
// point now rejects anything that is not one before it ever reaches Postgres.
const WORKSPACE_ID = '00000000-0000-0000-0000-000000000ff1';
const USER_ID = '00000000-0000-0000-0000-000000000ff2';
const ESTIMATE_ID = '3f1c2b4e-5d6a-4f8b-9c0d-1e2f3a4b5c6d';
const POINT_ID = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

/** The chain methods the estimate procedures use, all of them no-ops. */
const CHAIN_METHODS = ['from', 'where', 'limit', 'orderBy', 'set', 'values', 'returning'] as const;

type FakeQuery = Promise<unknown> & Record<(typeof CHAIN_METHODS)[number], () => FakeQuery>;

/**
 * A stand-in for a drizzle query builder: it ignores what it is asked and
 * resolves to the next queued result. Chaining is a no-op, and the queue is
 * consumed in the order the procedure issues its round trips — so a test reads
 * as the sequence of queries the procedure makes, and a procedure that asks one
 * question too many fails loudly rather than silently reusing a result.
 */
function makeQuery(pull: () => unknown): FakeQuery {
  const chain = Promise.resolve(pull()) as FakeQuery;
  for (const method of CHAIN_METHODS) {
    Object.defineProperty(chain, method, { value: () => chain });
  }
  return chain;
}

function makeDb(results: unknown[]) {
  let index = 0;
  const pull = () => {
    if (index >= results.length) {
      throw new Error(`Procedure issued more queries than the test queued (${results.length}).`);
    }
    return results[index++];
  };

  const tx: Record<string, unknown> = {
    select: () => makeQuery(pull),
    insert: () => makeQuery(pull),
    update: () => makeQuery(pull),
    delete: () => makeQuery(pull),
    // A router opening its own transaction inside the request's transaction is
    // a savepoint in Postgres. Here it is the same handle, so queued replies
    // are consumed in one order regardless of nesting.
    transaction: async (fn: (t: unknown) => unknown) => fn(tx),
    // `workspaceScoped` sets the row-level security scope with a raw statement
    // before the procedure runs. Not queued through `pull`, because it is
    // middleware bookkeeping rather than a query the procedure asked for.
    execute: async () => [],
    // The membership lookup happens inside the same transaction, so it has to
    // be reachable from the transaction handle and not only from the pool.
    query: {
      members: {
        findFirst: async () => ({
          role: 'admin',
          workspace: { id: WORKSPACE_ID, slug: 'acme' },
        }),
      },
    },
  };

  return {
    queriesRun: () => index,
    db: {
      query: {
        members: {
          findFirst: async () => ({
            role: 'admin',
            workspace: { id: WORKSPACE_ID, slug: 'acme' },
          }),
        },
      },
      transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
    } as unknown as Context['db'],
  };
}

function makeCaller(results: unknown[]) {
  const { db, queriesRun } = makeDb(results);
  const context: Context = {
    db,
    session: { userId: USER_ID, email: 'dev@example.com', activeWorkspaceId: WORKSPACE_ID },
    actor: { kind: 'human', userId: USER_ID },
    request: {},
  };
  return { caller: createCallerFactory(estimateRouter)(context), queriesRun };
}

describe('estimate.delete', () => {
  it('refuses while work items are sized with the scale, and says how many', async () => {
    const { caller } = makeCaller([
      [{ id: ESTIMATE_ID, name: 'Fibonacci' }], // the estimate
      [{ id: POINT_ID }, { id: 'p2' }], // its points
      [{ items: 3 }], // work items still using them
    ]);

    const attempt = caller.delete({ id: ESTIMATE_ID });

    await expect(attempt).rejects.toMatchObject({
      cause: {
        code: 'CONFLICT',
        details: { reason: 'estimate_in_use', workItemCount: 3, estimateId: ESTIMATE_ID },
      },
    });
    // The count and the way out both belong in the message: the caller has to
    // know the size of the job before deciding to do it.
    await expect(attempt).rejects.toThrow(/3 work items are sized with it/);
    await expect(attempt).rejects.toThrow(/deactivate the scale/);
  });

  it('uses the singular when exactly one item is affected', async () => {
    const { caller } = makeCaller([
      [{ id: ESTIMATE_ID, name: 'Fibonacci' }],
      [{ id: POINT_ID }],
      [{ items: 1 }],
    ]);

    await expect(caller.delete({ id: ESTIMATE_ID })).rejects.toThrow(
      /1 work item is sized with it/,
    );
  });

  it('deletes once nothing references the points', async () => {
    const { caller, queriesRun } = makeCaller([
      [{ id: ESTIMATE_ID, name: 'Fibonacci' }],
      [{ id: POINT_ID }],
      [{ items: 0 }],
      [], // the delete
    ]);

    await expect(caller.delete({ id: ESTIMATE_ID })).resolves.toEqual({ id: ESTIMATE_ID });
    expect(queriesRun()).toBe(4);
  });

  it('skips the usage query entirely for a scale with no points', async () => {
    const { caller, queriesRun } = makeCaller([
      [{ id: ESTIMATE_ID, name: 'Empty' }],
      [], // no points
      [], // straight to the delete
    ]);

    await expect(caller.delete({ id: ESTIMATE_ID })).resolves.toEqual({ id: ESTIMATE_ID });
    expect(queriesRun()).toBe(3);
  });

  it('reports an estimate outside the workspace as not found', async () => {
    const { caller } = makeCaller([[]]);

    await expect(caller.delete({ id: ESTIMATE_ID })).rejects.toMatchObject({
      cause: { code: 'NOT_FOUND' },
    });
  });
});

describe('estimate.deletePoint', () => {
  it('refuses to strand the work items sized with that one point', async () => {
    const { caller } = makeCaller([
      [{ id: POINT_ID, value: '5' }], // the point
      [{ items: 2 }], // work items on it
    ]);

    const attempt = caller.deletePoint({ id: POINT_ID });

    await expect(attempt).rejects.toMatchObject({
      cause: { code: 'CONFLICT', details: { reason: 'point_in_use', workItemCount: 2 } },
    });
    await expect(attempt).rejects.toThrow(/2 work items are sized "5"/);
  });

  it('removes an unused point', async () => {
    const { caller } = makeCaller([[{ id: POINT_ID, value: '21' }], [{ items: 0 }], []]);

    await expect(caller.deletePoint({ id: POINT_ID })).resolves.toEqual({ id: POINT_ID });
  });
});
