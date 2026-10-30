import { createInMemoryBus, topics } from '@stoop/realtime';
import type { RealtimeEvent } from '@stoop/realtime';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { Actor, Context } from './context.js';
import { createCallerFactory, router, workspaceProcedure } from './trpc.js';

/**
 * Transaction ordering, end to end through the choke point.
 *
 * The guarantee under test is the one Phase 2 exists to make: a client never
 * sees a stale read after its own write. That reduces to three things being
 * true at once — an event is published only after its transaction committed, it
 * carries a number that increases in commit order, and a procedure that failed
 * publishes nothing at all. Each is easy to get right in isolation and easy to
 * lose when a router is written in a hurry, which is why none of them is a
 * router's responsibility.
 */

const WORKSPACE_ID = '00000000-0000-0000-0000-000000000ff1';
const USER_ID = '00000000-0000-0000-0000-000000000ff2';
const DOC_ID = '11111111-1111-4111-8111-111111111111';

/**
 * A database fake that models the counter and the commit boundary.
 *
 * The counter has to be real here. A stub returning a constant would agree with
 * a middleware that never bumped it, and the ordering property is the entire
 * point of the file.
 */
function makeDb(options: { failCommit?: boolean } = {}) {
  const state = { seq: 0, rows: 0 };
  /** What the counter and the rows looked like at each commit. */
  const committed: { seq: number; rows: number }[] = [];
  /** `seq` as it stood when each event was handed to the bus. */
  const publishedAt: number[] = [];
  /** How many transactions had committed when each event was handed over. */
  const commitsAtPublish: number[] = [];

  const tx = {
    execute: async () => [],
    query: {
      members: {
        findFirst: async () => ({
          role: 'owner',
          workspace: { id: WORKSPACE_ID, slug: 'acme' },
        }),
      },
    },
    // `select(...).from(...).where(...)` — the counter read.
    select: () => ({
      from: () => ({
        where: async () => (state.seq === 0 ? [] : [{ seq: state.seq }]),
      }),
    }),
    // `insert(...).values(...).onConflictDoUpdate(...).returning(...)` — the bump.
    insert: () => ({
      values: () => ({
        onConflictDoUpdate: () => ({
          returning: async () => {
            state.seq += 1;
            return [{ seq: state.seq }];
          },
        }),
      }),
    }),
    /** Stands in for whatever a procedure writes. */
    write: () => {
      state.rows += 1;
    },
  };

  async function run<T>(fn: (t: typeof tx) => Promise<T>): Promise<T> {
    const before = { ...state };
    try {
      const value = await fn(tx);
      if (options.failCommit) throw new Error('the connection dropped at commit');
      committed.push({ seq: state.seq, rows: state.rows });
      return value;
    } catch (error) {
      // Postgres rolls back to where the transaction started.
      state.seq = before.seq;
      state.rows = before.rows;
      throw error;
    }
  }

  (tx as Record<string, unknown>).transaction = run;

  return {
    db: { transaction: run, query: tx.query } as unknown as Context['db'],
    state,
    committed,
    publishedAt,
    commitsAtPublish,
    tx,
  };
}

function makeContext(overrides: { failCommit?: boolean; actor?: Partial<Actor> } = {}) {
  const database = makeDb({ ...(overrides.failCommit ? { failCommit: true } : {}) });
  const bus = createInMemoryBus();
  const received: RealtimeEvent[] = [];
  const observed: { seq?: number } = {};

  const context = {
    db: database.db,
    session: { userId: USER_ID, email: 'dev@example.com' },
    actor: { kind: 'human', userId: USER_ID, ...overrides.actor },
    request: {},
    bus,
    observed,
  } as unknown as Context;

  return { context, bus, received, observed, ...database };
}

async function watch(
  bus: ReturnType<typeof createInMemoryBus>,
  received: RealtimeEvent[],
  database: {
    state: { seq: number };
    publishedAt: number[];
    committed?: unknown[];
    commitsAtPublish?: number[];
  },
) {
  await bus.subscribe(topics.document(WORKSPACE_ID, DOC_ID), (event) => {
    received.push(event);
    database.publishedAt.push(database.state.seq);
    database.commitsAtPublish?.push(database.committed?.length ?? 0);
  });
}

const scoped = z.object({ workspaceId: z.string() });

const appRouter = router({
  /** Writes a row, then announces it. The ordinary shape. */
  move: workspaceProcedure
    .meta({ permission: 'document:update' })
    .input(scoped)
    .mutation(({ ctx }) => {
      (ctx.db as unknown as { write: () => void }).write();
      ctx.emit({
        topic: topics.document(WORKSPACE_ID, DOC_ID),
        type: 'document.updated',
        payload: { id: 'w1' },
      });
      return 'moved';
    }),

  /** Announces two changes in one call. They must share a sequence number. */
  moveTwo: workspaceProcedure
    .meta({ permission: 'document:update' })
    .input(scoped)
    .mutation(({ ctx }) => {
      for (const id of ['w1', 'w2']) {
        ctx.emit({
          topic: topics.document(WORKSPACE_ID, DOC_ID),
          type: 'document.updated',
          payload: { id },
        });
      }
      return 'moved';
    }),

  /** Writes, announces, then fails. */
  moveThenFail: workspaceProcedure
    .meta({ permission: 'document:update' })
    .input(scoped)
    .mutation(({ ctx }) => {
      (ctx.db as unknown as { write: () => void }).write();
      ctx.emit({
        topic: topics.document(WORKSPACE_ID, DOC_ID),
        type: 'document.updated',
        payload: { id: 'w1' },
      });
      throw new Error('and then it went wrong');
    }),

  /** A read. Announces nothing. */
  list: workspaceProcedure
    .meta({ permission: 'document:read' })
    .input(scoped)
    .query(() => 'listed'),
});

const createCaller = createCallerFactory(appRouter);

describe('publishing', () => {
  it('publishes only after the transaction has committed', async () => {
    // A subscriber that can read a change before it lands is the exact race
    // this whole mechanism exists to close.
    const harness = makeContext();
    await watch(harness.bus, harness.received, harness);

    await createCaller(harness.context).move({ workspaceId: WORKSPACE_ID });

    expect(harness.received).toHaveLength(1);
    // Both had committed at the moment of publishing: the scoped transaction
    // is a savepoint inside the outer one, and until Oct 29 this published
    // between the two, while the outer transaction still held its locks.
    expect(harness.commitsAtPublish).toEqual([2]);
  });

  it('publishes nothing when the procedure fails', async () => {
    const harness = makeContext();
    await watch(harness.bus, harness.received, harness);

    await expect(
      createCaller(harness.context).moveThenFail({ workspaceId: WORKSPACE_ID }),
    ).rejects.toThrow();

    expect(harness.received).toEqual([]);
    // And the write it managed before failing is gone with it.
    expect(harness.state.rows).toBe(0);
  });

  it('publishes nothing when the commit itself fails', async () => {
    // The window between "the resolver returned" and "Postgres said yes".
    // Announcing a change that the database then refused is worse than being
    // late: every other client draws a state that does not exist.
    const harness = makeContext({ failCommit: true });
    await watch(harness.bus, harness.received, harness);

    await expect(createCaller(harness.context).move({ workspaceId: WORKSPACE_ID })).rejects.toThrow(
      /connection dropped/,
    );

    expect(harness.received).toEqual([]);
  });

  it('does not touch the counter for a procedure that announces nothing', async () => {
    // Every mutation taking the workspace's write lock would serialise reads
    // against writes for no reason at all.
    const harness = makeContext();
    await createCaller(harness.context).list({ workspaceId: WORKSPACE_ID });
    expect(harness.state.seq).toBe(0);
  });
});

describe('sequence numbers', () => {
  it('increases by one per announcing mutation', async () => {
    const harness = makeContext();
    await watch(harness.bus, harness.received, harness);
    const caller = createCaller(harness.context);

    await caller.move({ workspaceId: WORKSPACE_ID });
    await caller.move({ workspaceId: WORKSPACE_ID });
    await caller.move({ workspaceId: WORKSPACE_ID });

    expect(harness.received.map((event) => event.seq)).toEqual([1, 2, 3]);
  });

  it('gives every event from one transaction the same number', async () => {
    // They committed together, so they are equally fresh. Numbering them apart
    // would let a client apply half a transaction and believe it is current.
    const harness = makeContext();
    await watch(harness.bus, harness.received, harness);

    await createCaller(harness.context).moveTwo({ workspaceId: WORKSPACE_ID });

    expect(harness.received.map((event) => event.seq)).toEqual([1, 1]);
  });

  it('does not advance when the transaction rolls back', async () => {
    // A number handed out to a write that never landed would leave a permanent
    // gap that clients read as "there is an update I have not seen".
    const harness = makeContext();
    const caller = createCaller(harness.context);

    await caller.move({ workspaceId: WORKSPACE_ID });
    await expect(caller.moveThenFail({ workspaceId: WORKSPACE_ID })).rejects.toThrow();
    await caller.move({ workspaceId: WORKSPACE_ID });

    expect(harness.state.seq).toBe(2);
  });

  it('reports the sequence a read observed', async () => {
    // What lets a client tell a fresh snapshot from one that predates its own
    // write. Without it there is no way to know a refetch came back stale.
    const harness = makeContext();
    const caller = createCaller(harness.context);

    await caller.move({ workspaceId: WORKSPACE_ID });
    await caller.list({ workspaceId: WORKSPACE_ID });

    expect(harness.observed.seq).toBe(1);
  });

  it('reports the sequence a write was given', async () => {
    const harness = makeContext();
    await createCaller(harness.context).move({ workspaceId: WORKSPACE_ID });
    expect(harness.observed.seq).toBe(1);
  });
});

describe('attribution', () => {
  it('names the person who caused the change', async () => {
    // The client drops the echo of its own optimistic update on this. Without
    // it, a card the user just dragged visibly settles twice.
    const harness = makeContext();
    await watch(harness.bus, harness.received, harness);

    await createCaller(harness.context).move({ workspaceId: WORKSPACE_ID });

    expect(harness.received[0]?.actorId).toBe(USER_ID);
  });

  it('carries no actor for a change an agent made', async () => {
    // An agent's write is not any client's echo, and every open board should
    // draw it. Attributing it to the user who prompted the agent would hide it
    // from the one person most likely to be watching for it.
    const harness = makeContext({ actor: { kind: 'agent', origin: 'assistant' } });
    await watch(harness.bus, harness.received, harness);

    await createCaller(harness.context).move({
      workspaceId: WORKSPACE_ID,
      // biome-ignore lint/suspicious/noExplicitAny: the approval token is on the request, not the input.
    } as any);

    expect(harness.received[0]?.actorId).toBeUndefined();
  });
});
