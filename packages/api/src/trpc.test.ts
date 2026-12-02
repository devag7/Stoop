import { errors } from '@stoop/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Actor, Context } from './context.js';
import { fingerprintArgs } from './lib/approvals.js';
import { createCallerFactory, protectedProcedure, router, workspaceProcedure } from './trpc.js';

/**
 * Tests for the choke point.
 *
 * Everything here is a security property, not a convenience. Each test names
 * the guarantee it protects, because a failure means the AI or an API caller
 * has gained authority the design never granted.
 */

// Real UUIDs: the scope is cast to `uuid` by the policies, and the choke
// point now rejects anything that is not one before it ever reaches Postgres.
const WORKSPACE_ID = '00000000-0000-0000-0000-000000000ff1';
const USER_ID = '00000000-0000-0000-0000-000000000ff2';

/**
 * Stand-in for the membership lookup the middleware performs.
 *
 * `workspaceScoped` runs the whole request inside a transaction so it can set
 * the row-level security scope on it, so the fake has to model that: a
 * transaction that records the scope actually set, and the membership query
 * running inside it. `scopeSet` is asserted below — a middleware that opened a
 * transaction but forgot the scope would otherwise look identical here while
 * leaving every query unpoliced in production.
 */
/**
 * What the `ai_approvals` table holds for the call under test.
 *
 * Supplied per test rather than derived, because the point of these cases is
 * what the choke point *decides* about a given row. A fake that worked out for
 * itself whether an approval was spendable would be re-implementing
 * `spendApproval` and agreeing with it by construction — the failure mode
 * CONTEXT.md §10 names as worse than having no test.
 */
interface ApprovalFixture {
  /** The row the diagnosis SELECT finds. `undefined` models no such approval. */
  row?: Record<string, unknown>;
  /**
   * What the conditional UPDATE returns. Defaults to one row, i.e. the spend
   * succeeded; `[]` models losing the race to a concurrent call.
   */
  spend?: Record<string, unknown>[];
}

function makeDb(membership: { role: string } | undefined, approval: ApprovalFixture = {}) {
  const scopes: string[] = [];
  /** Every `.set(…)` the approval UPDATE carried, so a test can assert on it. */
  const updates: Record<string, unknown>[] = [];
  /**
   * What each transaction did.
   *
   * Modelled rather than recorded, because the property under test is whether
   * Postgres would have committed. `postgres` commits when the callback returns
   * and rolls back when it throws — so a fake that only counted calls would
   * agree with a middleware that never rolls back anything.
   */
  const transactions: ('committed' | 'rolled back')[] = [];

  const tx = {
    execute: async (statement: unknown) => {
      // The scope is set via `set_config`; capture the bound values.
      //
      // In a drizzle `sql` template the literal fragments are objects whose
      // `value` is an array of strings, and the *interpolated* values are bare
      // strings sitting between them. Reading `chunk.value` therefore captured
      // nothing at all — which is why the assertion this fake exists for was
      // never actually written.
      const chunks = (statement as { queryChunks?: unknown[] })?.queryChunks ?? [];
      for (const chunk of chunks) {
        if (typeof chunk === 'string') scopes.push(chunk);
      }
      return [];
    },
    query: {
      members: {
        findFirst: async () =>
          membership ? { ...membership, workspace: { id: WORKSPACE_ID, slug: 'acme' } } : undefined,
      },
    },

    // Just enough builder for `spendApproval`: one SELECT to diagnose and one
    // conditional UPDATE to take the row. Both are terminal `await`s, so each
    // link returns itself and the last one is thenable.
    select: () => {
      const chain = {
        from: () => chain,
        where: async () => (approval.row ? [approval.row] : []),
      };
      return chain;
    },
    // Only the workspace write counter inserts here; a procedure that emits an
    // event bumps it before committing.
    insert: () => {
      const chain = {
        values: () => chain,
        onConflictDoUpdate: () => chain,
        returning: async () => [{ seq: 1 }],
      };
      return chain;
    },
    update: () => {
      const chain = {
        set: (values: Record<string, unknown>) => {
          updates.push(values);
          return chain;
        },
        where: () => chain,
        returning: async () => approval.spend ?? (approval.row ? [{ id: approval.row.id }] : []),
      };
      return chain;
    },
  };

  // `authed` opens a transaction to set the user scope, and `workspaceScoped`
  // opens another inside it for the workspace scope — a savepoint in Postgres.
  // The fake collapses both onto the same handle, so `tx` must itself offer
  // `transaction`.
  async function run<T>(fn: (t: typeof tx) => Promise<T>): Promise<T> {
    try {
      const value = await fn(tx);
      transactions.push('committed');
      return value;
    } catch (error) {
      transactions.push('rolled back');
      throw error;
    }
  }

  (tx as Record<string, unknown>).transaction = run;
  // Readable from inside a procedure too, where `ctx.db` is this handle.
  (tx as Record<string, unknown>).__transactions = transactions;

  const db = {
    __scopes: scopes,
    __transactions: transactions,
    __updates: updates,
    transaction: run,
    query: tx.query,
  };

  return db as unknown as Context['db'] & {
    __scopes: string[];
    __transactions: ('committed' | 'rolled back')[];
    __updates: Record<string, unknown>[];
  };
}

function makeContext(overrides: {
  role?: string;
  actor?: Partial<Actor> | null;
  approvalToken?: string;
  /** The `ai_approvals` state this call meets. See {@link ApprovalFixture}. */
  approval?: ApprovalFixture;
  /** Supply one to exercise throttling; absent means unlimited. */
  limits?: Context['limits'];
  member?: boolean;
  /**
   * Whether the session carries an active workspace.
   *
   * Default `false`, and that default is the point. Every context here used to
   * set one, so every test resolved its workspace from the session — and the
   * branch real callers use, where the id arrives in the procedure's input, was
   * covered by nothing. It was broken the whole time.
   */
  activeWorkspace?: boolean;
}): Context {
  const {
    role = 'member',
    actor,
    approvalToken,
    approval = {},
    limits,
    member = true,
    activeWorkspace = false,
  } = overrides;
  return {
    db: makeDb(member ? { role } : undefined, approval),
    session:
      actor === null
        ? null
        : {
            userId: USER_ID,
            email: 'dev@example.com',
            ...(activeWorkspace ? { activeWorkspaceId: WORKSPACE_ID } : {}),
          },
    actor: actor === null ? null : ({ kind: 'human', userId: USER_ID, ...actor } as Actor),
    request: { approvalToken },
    ...(limits ? { limits } : {}),
  };
}

/**
 * Every procedure declares `workspaceId` on its input, because every real one
 * does. Modelling them without it was how the input branch went untested: the
 * fakes could only ever resolve a workspace the way no client does.
 */
const scoped = z.object({ workspaceId: z.string() });

/** The approval id the agent presents. Any uuid; the row is what decides. */
const APPROVAL_ID = '00000000-0000-0000-0000-000000000ff3';
const OTHER_USER = '00000000-0000-0000-0000-000000000ff4';

/**
 * A live approval for one exact call.
 *
 * The fingerprint is computed with the same function the choke point uses, and
 * that is the point rather than a shortcut: what is being tested is whether two
 * *different* calls hash apart, so a hand-written hash would only assert that
 * the test and the code agree on a constant.
 */
function approvalFor(path: string, args: unknown): Record<string, unknown> {
  return {
    id: APPROVAL_ID,
    userId: USER_ID,
    procedurePath: path,
    fingerprint: fingerprintArgs(args),
    approvedAt: new Date(),
    consumedAt: null,
    expiresAt: new Date(Date.now() + 60_000),
  };
}

/** What ran after a procedure that failed. Must stay empty. */
const ranAfterFailure: string[] = [];

const appRouter = router({
  read: workspaceProcedure
    .meta({ permission: 'document:read' })
    .input(scoped)
    .query(() => 'ok'),

  deleteWorkspace: workspaceProcedure
    .meta({
      permission: 'workspace:delete',
      ai: {
        expose: true,
        description: 'Delete the workspace.',
        mutation: true,
        risk: 'destructive',
      },
    })
    .input(scoped)
    .mutation(() => 'deleted'),

  updateItem: workspaceProcedure
    .meta({
      permission: 'document:update',
      ai: { expose: true, description: 'Update a work item.', mutation: true, risk: 'low' },
    })
    .input(scoped)
    .mutation(() => 'updated'),

  /** Arguments beyond the workspace id, so the binding has something to bind. */
  renameItem: workspaceProcedure
    .meta({
      permission: 'document:update',
      ai: { expose: true, description: 'Rename a work item.', mutation: true, risk: 'low' },
    })
    .input(scoped.extend({ title: z.string() }))
    .mutation(() => 'renamed'),

  /** The one exemption the metadata allows, and only at `risk: 'low'`. */
  markRead: workspaceProcedure
    .meta({
      permission: 'document:update',
      ai: {
        expose: true,
        description: 'Mark it read.',
        mutation: true,
        risk: 'low',
        autoApprove: { reason: 'Reversible, private to the caller, and trivially undone.' },
      },
    })
    .input(scoped)
    .mutation(() => 'marked'),

  /** Declares the expensive bucket, the one that spends a workspace's money. */
  askModel: workspaceProcedure
    .meta({ permission: 'document:read', rateLimit: 'ai' })
    .input(scoped)
    .mutation(() => 'answered'),

  /** No input at all — the only shape that can rely on the session fallback. */
  readFromSession: workspaceProcedure.meta({ permission: 'document:read' }).query(() => 'ok'),

  /** A router raising a domain error the way all 98 of the real ones do. */
  missing: workspaceProcedure
    .meta({ permission: 'document:read' })
    .input(scoped)
    .query(() => {
      throw errors.notFound('work item');
    }),

  /** A mutation that fails after its approval has been spent. */
  brokenMutation: workspaceProcedure
    .meta({
      permission: 'document:update',
      ai: { expose: true, description: 'Fails.', mutation: true, risk: 'low' },
    })
    .input(scoped)
    .mutation(() => {
      throw errors.notFound('work item');
    }),

  /** Queues work for after the commit, and reports through the response. */
  queuesWork: workspaceProcedure
    .meta({ permission: 'document:update' })
    .input(scoped)
    .mutation(({ ctx }) => {
      const response = { sent: false, sawCommits: [] as string[] };
      const db = ctx.db as unknown as { __transactions: string[] };
      ctx.afterCommit(() => {
        response.sawCommits = [...db.__transactions];
        response.sent = true;
      });
      return response;
    }),

  /** Queues work, then fails. */
  queuesThenFails: workspaceProcedure
    .meta({ permission: 'document:update' })
    .input(scoped)
    .mutation(({ ctx }) => {
      ctx.afterCommit(() => {
        throw new Error('must never run');
      });
      throw errors.conflict('it went wrong after queuing');
    }),

  /** The same, before any workspace is known: `authed` alone owns the queue. */
  queuesThenFailsUnscoped: protectedProcedure.mutation(({ ctx }) => {
    ctx.afterCommit?.(() => {
      ranAfterFailure.push('ran');
    });
    throw errors.conflict('it went wrong after queuing');
  }),

  /** Queued work that itself fails, followed by work that does not. */
  queuesFailingWork: workspaceProcedure
    .meta({ permission: 'document:update' })
    .input(scoped)
    .mutation(({ ctx }) => {
      const response = { second: false };
      ctx.afterCommit(async () => {
        throw new Error('the mail server hung up');
      });
      ctx.afterCommit(() => {
        response.second = true;
      });
      return response;
    }),

  /** Announces one event, whose payload carries text that must stay out of logs. */
  announces: workspaceProcedure
    .meta({ permission: 'document:update' })
    .input(scoped)
    .mutation(({ ctx }) => {
      ctx.emit({
        topic: `stp:1:${WORKSPACE_ID}:channel:c1`,
        type: 'message.created',
        payload: { body: 'the private words' },
      });
      return { ok: true };
    }),

  /** A genuine fault, to prove the mapping does not swallow one. */
  broken: workspaceProcedure
    .meta({ permission: 'document:read' })
    .input(scoped)
    .query(() => {
      throw new Error('the database fell over');
    }),
});

const createCaller = createCallerFactory(appRouter);

describe('authentication', () => {
  it('rejects anonymous callers', async () => {
    const caller = createCaller(makeContext({ actor: null }));
    await expect(caller.read({ workspaceId: WORKSPACE_ID })).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
  });
});

describe('workspace scoping', () => {
  it('allows a member through', async () => {
    const caller = createCaller(makeContext({ role: 'member' }));
    await expect(caller.read({ workspaceId: WORKSPACE_ID })).resolves.toBe('ok');
  });

  it('reports a workspace the caller does not belong to as not found', async () => {
    // Deliberately NOT_FOUND rather than FORBIDDEN: a non-member must not be
    // able to confirm a workspace exists by probing its id.
    const caller = createCaller(makeContext({ member: false }));
    await expect(caller.read({ workspaceId: WORKSPACE_ID })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('permissions', () => {
  it('blocks a role that lacks the declared permission', async () => {
    const caller = createCaller(makeContext({ role: 'guest' }));
    await expect(caller.deleteWorkspace({ workspaceId: WORKSPACE_ID })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('allows a role that holds it', async () => {
    const caller = createCaller(makeContext({ role: 'owner' }));
    await expect(caller.deleteWorkspace({ workspaceId: WORKSPACE_ID })).resolves.toBe('deleted');
  });
});

describe('agent restrictions', () => {
  it('refuses a destructive administrative action even when acting for an owner', async () => {
    // The guarantee: an agent is bounded by agentCan(), not by the user's role.
    const caller = createCaller(
      makeContext({
        role: 'owner',
        actor: { kind: 'agent', origin: 'mcp' },
        approvalToken: APPROVAL_ID,
        approval: { row: approvalFor('deleteWorkspace', { workspaceId: WORKSPACE_ID }) },
      }),
    );
    await expect(caller.deleteWorkspace({ workspaceId: WORKSPACE_ID })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('requires confirmation before an agent mutation runs', async () => {
    const caller = createCaller(
      makeContext({ role: 'member', actor: { kind: 'agent', origin: 'assistant' } }),
    );
    await expect(caller.updateItem({ workspaceId: WORKSPACE_ID })).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
  });

  it('runs the agent mutation once an approval for that exact call is present', async () => {
    const caller = createCaller(
      makeContext({
        role: 'member',
        actor: { kind: 'agent', origin: 'assistant' },
        approvalToken: APPROVAL_ID,
        approval: { row: approvalFor('updateItem', { workspaceId: WORKSPACE_ID }) },
      }),
    );
    await expect(caller.updateItem({ workspaceId: WORKSPACE_ID })).resolves.toBe('updated');
  });

  it('does not ask a human to confirm what they already clicked', async () => {
    const caller = createCaller(makeContext({ role: 'member' }));
    await expect(caller.updateItem({ workspaceId: WORKSPACE_ID })).resolves.toBe('updated');
  });

  it('lets a low-risk mutation declare itself pre-approved', async () => {
    const caller = createCaller(
      makeContext({ role: 'member', actor: { kind: 'agent', origin: 'assistant' } }),
    );
    await expect(caller.markRead({ workspaceId: WORKSPACE_ID })).resolves.toBe('marked');
  });
});

/**
 * What an approval actually authorises.
 *
 * This is the half that did not exist. `assertConfirmed` checked that
 * `request.approvalToken` was a non-empty string and nothing else — not who
 * approved it, not what they approved, not whether it had been used. The two
 * tests covering it passed the literal `'approved'`, so the suite agreed that
 * any string authorised any mutation, which is what the product did.
 *
 * Every case below is a way an approval can fail to be about the call in front
 * of it. They matter individually: an agent that reuses a token, or replays one
 * against a neighbouring procedure, is the failure this mechanism exists for,
 * and none of them looks like an error from the outside.
 */
describe('what an approval authorises', () => {
  const agent = { kind: 'agent', origin: 'assistant' } as const;

  it('will not run a procedure the approval was not for', async () => {
    // Approving "update this item" must not execute "delete the workspace".
    const caller = createCaller(
      makeContext({
        role: 'owner',
        actor: agent,
        approvalToken: APPROVAL_ID,
        approval: { row: approvalFor('updateItem', { workspaceId: WORKSPACE_ID }) },
      }),
    );

    await expect(caller.updateItem({ workspaceId: WORKSPACE_ID })).resolves.toBe('updated');

    const replay = createCaller(
      makeContext({
        role: 'owner',
        actor: agent,
        approvalToken: APPROVAL_ID,
        approval: { row: approvalFor('updateItem', { workspaceId: WORKSPACE_ID }) },
      }),
    );
    await expect(
      replay.renameItem({ workspaceId: WORKSPACE_ID, title: 'x' }),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  });

  it('will not run the same procedure with different arguments', async () => {
    // The one that makes this a control rather than a formality: without the
    // fingerprint, approving a rename to "Sprint plan" authorises a rename to
    // anything at all.
    const caller = createCaller(
      makeContext({
        role: 'member',
        actor: agent,
        approvalToken: APPROVAL_ID,
        approval: {
          row: approvalFor('renameItem', { workspaceId: WORKSPACE_ID, title: 'Sprint plan' }),
        },
      }),
    );

    await expect(
      caller.renameItem({ workspaceId: WORKSPACE_ID, title: 'Something else' }),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });

    await expect(
      caller.renameItem({ workspaceId: WORKSPACE_ID, title: 'Sprint plan' }),
    ).resolves.toBe('renamed');
  });

  it('will not run on an approval nobody has approved yet', async () => {
    const caller = createCaller(
      makeContext({
        role: 'member',
        actor: agent,
        approvalToken: APPROVAL_ID,
        approval: {
          row: { ...approvalFor('updateItem', { workspaceId: WORKSPACE_ID }), approvedAt: null },
        },
      }),
    );
    await expect(caller.updateItem({ workspaceId: WORKSPACE_ID })).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
  });

  it('will not run on an approval belonging to somebody else', async () => {
    // Same message as "no such approval", deliberately: the id is a bearer
    // capability and confirming one exists is a probe result.
    const caller = createCaller(
      makeContext({
        role: 'member',
        actor: agent,
        approvalToken: APPROVAL_ID,
        approval: {
          row: { ...approvalFor('updateItem', { workspaceId: WORKSPACE_ID }), userId: OTHER_USER },
        },
      }),
    );
    await expect(caller.updateItem({ workspaceId: WORKSPACE_ID })).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
  });

  it('will not run on an expired approval', async () => {
    const caller = createCaller(
      makeContext({
        role: 'member',
        actor: agent,
        approvalToken: APPROVAL_ID,
        approval: {
          row: {
            ...approvalFor('updateItem', { workspaceId: WORKSPACE_ID }),
            expiresAt: new Date(Date.now() - 1000),
          },
        },
      }),
    );
    await expect(caller.updateItem({ workspaceId: WORKSPACE_ID })).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
  });

  it('will not run on an approval already spent', async () => {
    const caller = createCaller(
      makeContext({
        role: 'member',
        actor: agent,
        approvalToken: APPROVAL_ID,
        approval: {
          row: {
            ...approvalFor('updateItem', { workspaceId: WORKSPACE_ID }),
            consumedAt: new Date(),
          },
        },
      }),
    );
    await expect(caller.updateItem({ workspaceId: WORKSPACE_ID })).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
  });

  it('refuses when a concurrent call took the approval first', async () => {
    // The diagnosis says spendable and the conditional UPDATE still matches no
    // row, because someone else got there between the two statements. The
    // UPDATE is the authority; the read is only there to explain.
    const caller = createCaller(
      makeContext({
        role: 'member',
        actor: agent,
        approvalToken: APPROVAL_ID,
        approval: { row: approvalFor('updateItem', { workspaceId: WORKSPACE_ID }), spend: [] },
      }),
    );
    await expect(caller.updateItem({ workspaceId: WORKSPACE_ID })).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
  });

  it('marks the approval used when it runs', async () => {
    const ctx = makeContext({
      role: 'member',
      actor: agent,
      approvalToken: APPROVAL_ID,
      approval: { row: approvalFor('updateItem', { workspaceId: WORKSPACE_ID }) },
    });
    const caller = createCaller(ctx);

    await expect(caller.updateItem({ workspaceId: WORKSPACE_ID })).resolves.toBe('updated');

    const written = (ctx.db as unknown as { __updates: Record<string, unknown>[] }).__updates;
    expect(written).toHaveLength(1);
    expect(written[0]?.consumedAt).toBeInstanceOf(Date);
  });

  it('un-spends the approval when the mutation itself fails', async () => {
    // Both statements are in the procedure's own transaction, so a rollback
    // takes the spend with it and the user retries the change they already
    // approved rather than approving it a second time.
    const ctx = makeContext({
      role: 'member',
      actor: agent,
      approvalToken: APPROVAL_ID,
      approval: { row: approvalFor('brokenMutation', { workspaceId: WORKSPACE_ID }) },
    });
    const caller = createCaller(ctx);

    await expect(caller.brokenMutation({ workspaceId: WORKSPACE_ID })).rejects.toThrow();

    const db = ctx.db as unknown as { __transactions: string[] };
    expect(db.__transactions).toContain('rolled back');
  });
});

/**
 * Throttling.
 *
 * `RATE_LIMITS` has carried four buckets since Phase 1 and only the auth one
 * was read, so every procedure here was unlimited — including `ai.complete`,
 * which spends the workspace's own money on each call and could be looped by
 * anyone holding `ai:use`. The limit was declared on the procedure, documented
 * in the constants, and enforced nowhere.
 */
describe('rate limiting', () => {
  /** Records what it was asked, and refuses once `refuseAfter` calls have passed. */
  function limiter(refuseAfter = Number.POSITIVE_INFINITY) {
    const asked: Array<{ key: string; limit: number; windowSeconds: number }> = [];
    return {
      asked,
      limits: {
        check: async (key: string, limit: number, windowSeconds: number) => {
          asked.push({ key, limit, windowSeconds });
          return asked.length > refuseAfter
            ? { allowed: false, retryAfter: 30 }
            : { allowed: true, retryAfter: 0 };
        },
      },
    };
  }

  it('counts an ordinary call against the api bucket', async () => {
    const { limits, asked } = limiter();
    const caller = createCaller(makeContext({ limits }));

    await caller.read({ workspaceId: WORKSPACE_ID });

    expect(asked[0]?.key).toBe(`api:${USER_ID}`);
    expect(asked[0]?.limit).toBe(600);
    expect(asked[0]?.windowSeconds).toBe(60);
  });

  it('counts a model call against the much smaller ai bucket', async () => {
    // The bucket that matters. Six hundred calls a minute to a provider is a
    // bill, not a rate limit.
    const { limits, asked } = limiter();
    const caller = createCaller(makeContext({ limits }));

    await caller.askModel({ workspaceId: WORKSPACE_ID });

    expect(asked[0]?.key).toBe(`ai:${USER_ID}`);
    expect(asked[0]?.limit).toBe(20);
  });

  it('keys on the person, so one caller cannot spend another’s budget', async () => {
    const { limits, asked } = limiter();
    const caller = createCaller(makeContext({ limits }));

    await caller.read({ workspaceId: WORKSPACE_ID });
    expect(asked[0]?.key).toContain(USER_ID);
  });

  it('refuses with a wait a caller can act on', async () => {
    const { limits } = limiter(0);
    const caller = createCaller(makeContext({ limits }));

    await expect(caller.read({ workspaceId: WORKSPACE_ID })).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    });
  });

  it('refuses before opening a transaction', async () => {
    // Placed before `authed` on purpose. Both `authed` and `workspaceScoped`
    // begin a transaction, so limiting further down would take a pool
    // connection for every request it was about to refuse — an outage caused
    // by the thing meant to prevent one.
    const { limits } = limiter(0);
    const ctx = makeContext({ limits });
    const caller = createCaller(ctx);

    await expect(caller.read({ workspaceId: WORKSPACE_ID })).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    });

    const db = ctx.db as unknown as { __transactions: string[] };
    expect(db.__transactions).toHaveLength(0);
  });

  it('does not count a caller who has not signed in', async () => {
    // Otherwise an unauthenticated flood exhausts a real user's budget, and
    // `authed` refuses them a line later anyway.
    const { limits, asked } = limiter();
    const caller = createCaller(makeContext({ actor: null, limits }));

    await expect(caller.read({ workspaceId: WORKSPACE_ID })).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    expect(asked).toHaveLength(0);
  });

  it('is unlimited when no limiter is configured', async () => {
    // Which is every unit test and `pnpm dev`. A limiter that could not be left
    // out would make the suite share a budget and fail in an order nobody could
    // reproduce.
    const caller = createCaller(makeContext({}));
    await expect(caller.read({ workspaceId: WORKSPACE_ID })).resolves.toBe('ok');
  });
});

/**
 * How the middleware finds the workspace.
 *
 * This is the branch every real caller takes and the one that was broken: the
 * middleware read tRPC's `input`, which is populated by the parser `.input()`
 * installs *after* it, so the value was always `undefined` and every request
 * fell through to `session.activeWorkspaceId` — which nothing writes. The
 * product answered 400 to every workspace-scoped call while this suite stayed
 * green, because its contexts all carried an active workspace. They no longer
 * do, by default.
 */
describe('resolving the workspace', () => {
  it('takes the workspace from the procedure input', async () => {
    const context = makeContext({ role: 'member' });
    expect(context.session?.activeWorkspaceId).toBeUndefined();

    const caller = createCaller(context);
    await expect(caller.read({ workspaceId: WORKSPACE_ID })).resolves.toBe('ok');
  });

  it('sets the row-level security scope to the workspace from the input', async () => {
    // Resolving the id is only half of it. If the scope were never set, every
    // query downstream would run unpoliced — which no assertion about the
    // return value can see.
    const context = makeContext({ role: 'member' });
    const caller = createCaller(context);
    await caller.read({ workspaceId: WORKSPACE_ID });

    expect((context.db as unknown as { __scopes: string[] }).__scopes).toContain(WORKSPACE_ID);
  });

  it('falls back to the session for a procedure that takes no input', async () => {
    const caller = createCaller(makeContext({ role: 'member', activeWorkspace: true }));
    await expect(caller.readFromSession()).resolves.toBe('ok');
  });

  it('refuses a call that names no workspace anywhere', async () => {
    const caller = createCaller(makeContext({ role: 'member' }));
    await expect(caller.readFromSession()).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('rejects a workspace id that is not a uuid before it reaches a policy', async () => {
    // Otherwise this surfaces as `invalid input syntax for type uuid` thrown
    // from inside whichever query ran first, naming nothing the caller sent.
    const caller = createCaller(makeContext({ role: 'member' }));
    await expect(caller.read({ workspaceId: 'not-a-uuid' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
  });
});

/**
 * What a domain error looks like on the wire.
 *
 * `errors.*` returns an `AppError`, which is not a `TRPCError` — so tRPC coded
 * every one of them `INTERNAL_SERVER_ERROR`. The message came through, which is
 * why the UI never looked wrong, but a non-member probing a workspace and a
 * server falling over were the same status. `typedErrors` maps them at the
 * choke point, once, for tRPC and for every transport built on it later.
 */
describe('typed errors', () => {
  it('gives a domain error its own code rather than a 500', async () => {
    const caller = createCaller(makeContext({ role: 'member' }));
    await expect(caller.missing({ workspaceId: WORKSPACE_ID })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('keeps the AppError as the cause, so the client payload is unchanged', async () => {
    const caller = createCaller(makeContext({ role: 'member' }));
    await expect(caller.missing({ workspaceId: WORKSPACE_ID })).rejects.toMatchObject({
      cause: { code: 'NOT_FOUND' },
    });
  });

  it('leaves a real fault as an internal error', async () => {
    // The mapping must not make every failure look like a handled one — an
    // unexpected throw still has to reach the logger as a fault.
    const caller = createCaller(makeContext({ role: 'member' }));
    await expect(caller.broken({ workspaceId: WORKSPACE_ID })).rejects.toMatchObject({
      code: 'INTERNAL_SERVER_ERROR',
    });
  });

  it('does not re-code an error that was already coded deliberately', async () => {
    // `assertPermission` raises FORBIDDEN with an AppError cause. Re-reading the
    // cause here would be how a deliberate choice gets quietly overridden.
    const caller = createCaller(makeContext({ role: 'guest' }));
    await expect(caller.deleteWorkspace({ workspaceId: WORKSPACE_ID })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });
});

/**
 * What happens to a transaction when a procedure fails.
 *
 * tRPC catches whatever a resolver throws and returns a `{ ok: false }` result
 * to the middleware chain — nothing propagates. So both middlewares here, which
 * wrap `next()` in `db.transaction(...)`, saw their callbacks return normally on
 * failure and Postgres committed: a mutation that wrote three rows and threw on
 * the fourth kept the three. `WorkspaceContext` documented the opposite from the
 * day it was written.
 */
describe('transactions', () => {
  function transactionsOf(context: Context): ('committed' | 'rolled back')[] {
    return (context.db as unknown as { __transactions: ('committed' | 'rolled back')[] })
      .__transactions;
  }

  it('rolls back when the resolver throws', async () => {
    const context = makeContext({ role: 'member' });
    const caller = createCaller(context);

    await expect(caller.broken({ workspaceId: WORKSPACE_ID })).rejects.toThrow();
    expect(transactionsOf(context)).not.toContain('committed');
  });

  it('rolls back when a procedure raises a domain error', async () => {
    // A CONFLICT thrown after two of three writes is the ordinary case, not an
    // exotic one — and it must leave the two behind no more than a crash would.
    const context = makeContext({ role: 'member' });
    const caller = createCaller(context);

    await expect(caller.missing({ workspaceId: WORKSPACE_ID })).rejects.toThrow();
    expect(transactionsOf(context)).not.toContain('committed');
  });

  it('rolls back when the caller is refused', async () => {
    const context = makeContext({ role: 'guest' });
    const caller = createCaller(context);

    await expect(caller.deleteWorkspace({ workspaceId: WORKSPACE_ID })).rejects.toThrow();
    expect(transactionsOf(context)).not.toContain('committed');
  });

  it('commits when the procedure succeeds', async () => {
    const context = makeContext({ role: 'owner' });
    const caller = createCaller(context);

    await expect(caller.deleteWorkspace({ workspaceId: WORKSPACE_ID })).resolves.toBe('deleted');
    expect(transactionsOf(context)).not.toContain('rolled back');
  });

  it('still reports the original failure, not the rollback', async () => {
    // The rollback is an implementation detail of getting the data right. A
    // caller who sees `Rollback` instead of their NOT_FOUND has been told
    // nothing useful.
    const caller = createCaller(makeContext({ role: 'member' }));
    await expect(caller.missing({ workspaceId: WORKSPACE_ID })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

/**
 * Work after the commit.
 *
 * The workspace transaction is a savepoint inside the one `authed` opens, so
 * "after the workspace transaction" is not "after the commit": the write
 * counter's row lock is still held, and an email sent there would hold it for
 * as long as the mail server took. These pin the queue to the real commit.
 */
describe('after the commit', () => {
  function transactionsOf(context: Context): string[] {
    return (context.db as unknown as { __transactions: string[] }).__transactions;
  }

  it('runs queued work once both transactions have committed', async () => {
    const result = await createCaller(makeContext({ role: 'member' })).queuesWork({
      workspaceId: WORKSPACE_ID,
    });
    expect(result.sent).toBe(true);
    expect(result.sawCommits).toEqual(['committed', 'committed']);
  });

  it('runs none of it when the procedure fails', async () => {
    const warnings: string[] = [];
    const context = {
      ...makeContext({ role: 'member' }),
      log: { warn: (_details: Record<string, unknown>, message: string) => warnings.push(message) },
    };
    await expect(
      createCaller(context).queuesThenFails({ workspaceId: WORKSPACE_ID }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(transactionsOf(context)).not.toContain('committed');
    expect(warnings).toEqual([]);
  });

  it('runs none of it when a procedure outside a workspace fails', async () => {
    await expect(
      createCaller(makeContext({ role: 'member' })).queuesThenFailsUnscoped(),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(ranAfterFailure).toEqual([]);
  });

  it('logs a failed task, runs the rest, and still answers', async () => {
    const warnings: Record<string, unknown>[] = [];
    const context = {
      ...makeContext({ role: 'member' }),
      log: { warn: (details: Record<string, unknown>) => warnings.push(details) },
    };
    const result = await createCaller(context).queuesFailingWork({ workspaceId: WORKSPACE_ID });
    expect(result.second).toBe(true);
    expect(warnings).toEqual([{ error: 'the mail server hung up' }]);
  });

  // Found on the first live deploy (Dec 2): the edge refusing a publish left
  // no trace anywhere, so "the other browser didn't update" had no lead.
  it('logs an event the bus failed to deliver, without its payload, and still answers', async () => {
    const warnings: { details: Record<string, unknown>; message: string }[] = [];
    const context: Context = {
      ...makeContext({ role: 'member' }),
      bus: {
        publish: async () => {
          throw new Error('edge answered 502');
        },
        subscribe: async () => async () => {},
      } as unknown as Context['bus'],
      log: { warn: (details, message) => warnings.push({ details, message }) },
    };
    const result = await createCaller(context).announces({ workspaceId: WORKSPACE_ID });
    expect(result).toEqual({ ok: true });
    expect(warnings).toEqual([
      {
        details: {
          error: 'edge answered 502',
          type: 'message.created',
          topic: `stp:1:${WORKSPACE_ID}:channel:c1`,
        },
        message: 'stoop: a realtime event was not delivered',
      },
    ]);
    expect(JSON.stringify(warnings)).not.toContain('the private words');
  });
});
