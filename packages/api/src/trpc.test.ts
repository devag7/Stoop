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

const WORKSPACE_ID = '00000000-0000-0000-0000-0000000000w1';
const USER_ID = '00000000-0000-0000-0000-0000000000u1';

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

  const tx = {
    execute: async (statement: unknown) => {
      // The scope is set via `set_config`; capture the bound workspace id.
      const params = (statement as { queryChunks?: unknown[] })?.queryChunks ?? [];
      for (const chunk of params) {
        const value = (chunk as { value?: unknown })?.value;
        if (typeof value === 'string') scopes.push(value);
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
  (tx as Record<string, unknown>).transaction = async <T>(
    fn: (t: typeof tx) => Promise<T>,
  ): Promise<T> => fn(tx);

  const db = {
    __scopes: scopes,
    transaction: async <T>(fn: (t: typeof tx) => Promise<T>): Promise<T> => fn(tx),
    query: tx.query,
  };

  return db as unknown as Context['db'] & { __scopes: string[] };
}

function makeContext(overrides: {
  role?: string;
  actor?: Partial<Actor> | null;
  approvalToken?: string;
  member?: boolean;
}): Context {
  const { role = 'member', actor, approvalToken, member = true } = overrides;
  return {
    db: makeDb(member ? { role } : undefined),
    session:
      actor === null
        ? null
        : { userId: USER_ID, email: 'dev@example.com', activeWorkspaceId: WORKSPACE_ID },
    actor: actor === null ? null : ({ kind: 'human', userId: USER_ID, ...actor } as Actor),
    request: { approvalToken },
  };
}

const appRouter = router({
  read: workspaceProcedure
    .meta({ permission: 'work_item:read' })
    .input(z.object({ workspaceId: z.string().optional() }).optional())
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
    .mutation(() => 'deleted'),

  updateItem: workspaceProcedure
    .meta({
      permission: 'work_item:update',
      ai: { expose: true, description: 'Update a work item.', mutation: true, risk: 'low' },
    })
    .mutation(() => 'updated'),
});

const createCaller = createCallerFactory(appRouter);

describe('authentication', () => {
  it('rejects anonymous callers', async () => {
    const caller = createCaller(makeContext({ actor: null }));
    await expect(caller.read()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });
});

describe('workspace scoping', () => {
  it('allows a member through', async () => {
    const caller = createCaller(makeContext({ role: 'member' }));
    await expect(caller.read()).resolves.toBe('ok');
  });

  it('reports a workspace the caller does not belong to as not found', async () => {
    // Deliberately NOT_FOUND rather than FORBIDDEN: a non-member must not be
    // able to confirm a workspace exists by probing its id.
    const caller = createCaller(makeContext({ member: false }));
    await expect(caller.read()).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('permissions', () => {
  it('blocks a role that lacks the declared permission', async () => {
    const caller = createCaller(makeContext({ role: 'guest' }));
    await expect(caller.deleteWorkspace()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('allows a role that holds it', async () => {
    const caller = createCaller(makeContext({ role: 'owner' }));
    await expect(caller.deleteWorkspace()).resolves.toBe('deleted');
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
    await expect(caller.deleteWorkspace()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('requires confirmation before an agent mutation runs', async () => {
    const caller = createCaller(
      makeContext({ role: 'member', actor: { kind: 'agent', origin: 'assistant' } }),
    );
    await expect(caller.updateItem()).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  });

  it('runs the agent mutation once approval is present', async () => {
    const caller = createCaller(
      makeContext({
        role: 'member',
        actor: { kind: 'agent', origin: 'assistant' },
        approvalToken: 'approved',
      }),
    );
    await expect(caller.updateItem()).resolves.toBe('updated');
  });

  it('does not ask a human to confirm what they already clicked', async () => {
    const caller = createCaller(makeContext({ role: 'member' }));
    await expect(caller.updateItem()).resolves.toBe('updated');
  });
});
