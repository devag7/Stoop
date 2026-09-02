import { errors } from '@sprintwire/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Actor, Context } from './context.js';
import { createCallerFactory, router, workspaceProcedure } from './trpc.js';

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
function makeDb(membership: { role: string } | undefined) {
  const scopes: string[] = [];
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

  const db = {
    __scopes: scopes,
    __transactions: transactions,
    transaction: run,
    query: tx.query,
  };

  return db as unknown as Context['db'] & {
    __scopes: string[];
    __transactions: ('committed' | 'rolled back')[];
  };
}

function makeContext(overrides: {
  role?: string;
  actor?: Partial<Actor> | null;
  approvalToken?: string;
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
    member = true,
    activeWorkspace = false,
  } = overrides;
  return {
    db: makeDb(member ? { role } : undefined),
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
  };
}

/**
 * Every procedure declares `workspaceId` on its input, because every real one
 * does. Modelling them without it was how the input branch went untested: the
 * fakes could only ever resolve a workspace the way no client does.
 */
const scoped = z.object({ workspaceId: z.string() });

const appRouter = router({
  read: workspaceProcedure
    .meta({ permission: 'work_item:read' })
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
      permission: 'work_item:update',
      ai: { expose: true, description: 'Update a work item.', mutation: true, risk: 'low' },
    })
    .input(scoped)
    .mutation(() => 'updated'),

  /** No input at all — the only shape that can rely on the session fallback. */
  readFromSession: workspaceProcedure.meta({ permission: 'work_item:read' }).query(() => 'ok'),

  /** A router raising a domain error the way all 98 of the real ones do. */
  missing: workspaceProcedure
    .meta({ permission: 'work_item:read' })
    .input(scoped)
    .query(() => {
      throw errors.notFound('work item');
    }),

  /** A genuine fault, to prove the mapping does not swallow one. */
  broken: workspaceProcedure
    .meta({ permission: 'work_item:read' })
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
        approvalToken: 'approved',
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

  it('runs the agent mutation once approval is present', async () => {
    const caller = createCaller(
      makeContext({
        role: 'member',
        actor: { kind: 'agent', origin: 'assistant' },
        approvalToken: 'approved',
      }),
    );
    await expect(caller.updateItem({ workspaceId: WORKSPACE_ID })).resolves.toBe('updated');
  });

  it('does not ask a human to confirm what they already clicked', async () => {
    const caller = createCaller(makeContext({ role: 'member' }));
    await expect(caller.updateItem({ workspaceId: WORKSPACE_ID })).resolves.toBe('updated');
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
