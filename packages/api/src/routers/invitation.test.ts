import { describe, expect, it } from 'vitest';

import { USER_ID, createFakeDb, fakeContext, uuid } from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { invitationRouter } from './invitation.js';

/**
 * Invitations.
 *
 * The token mechanics are tested where they live, in `@sprintwire/auth`. What
 * is worth asserting here is what this router adds on top: that an admin cannot
 * use an invitation to mint an owner, that the one-time token is returned to
 * the inviter and nowhere else, and that listing reads this workspace's pending
 * invitations and no others.
 */

const INVITATION_ID = uuid(140);

function invitationRow(over: Record<string, unknown> = {}) {
  return {
    id: INVITATION_ID,
    workspaceId: uuid(1),
    email: 'ada@example.com',
    role: 'member',
    status: 'pending',
    token: 'digest-not-the-token',
    teamIds: [],
    message: null,
    invitedById: USER_ID,
    acceptedByUserId: null,
    acceptedAt: null,
    expiresAt: new Date(Date.now() + 86_400_000),
    createdAt: new Date('2026-09-01'),
    updatedAt: new Date('2026-09-01'),
    ...over,
  };
}

function makeCaller(
  replies: readonly (readonly Record<string, unknown>[])[] = [],
  role: 'owner' | 'admin' | 'member' = 'admin',
) {
  const fake = createFakeDb({ role, replies });
  return { ...fake, caller: createCallerFactory(invitationRouter)(fakeContext(fake.db)) };
}

describe('listing', () => {
  it('reads this workspace’s pending invitations and nothing else', async () => {
    const { caller, ops } = makeCaller([[]]);
    await caller.list({});

    expect(ops[0]?.where).toContain('workspace_id');
    expect(ops[0]?.where).toContain('status');
    expect(ops[0]?.params).toContain('pending');
  });

  it('never selects the token column', async () => {
    // Even the digest has no business leaving the server through a list.
    const { caller, ops } = makeCaller([[]]);
    await caller.list({});
    expect(ops[0]?.columns ?? []).not.toContain('token');
  });

  it('leaves out an invitation whose date has passed', async () => {
    const { caller } = makeCaller([
      [
        {
          id: INVITATION_ID,
          email: 'late@example.com',
          role: 'member',
          status: 'pending',
          expiresAt: new Date(Date.now() - 1_000),
          createdAt: new Date('2026-09-01'),
          invitedById: USER_ID,
        },
      ],
    ]);
    const result = await caller.list({});
    expect(result.invitations).toEqual([]);
  });

  it('refuses a member, who cannot manage people', async () => {
    const { caller } = makeCaller([], 'member');
    await expect(caller.list({})).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('inviting', () => {
  it('will not let an admin invite an owner', async () => {
    // Otherwise an admin promotes themselves by inviting a second account.
    const { caller, ops } = makeCaller([], 'admin');
    await expect(caller.create({ email: 'boss@example.com', role: 'owner' })).rejects.toMatchObject(
      { cause: { code: 'FORBIDDEN' } },
    );
    expect(ops.some((op) => op.kind === 'insert')).toBe(false);
  });

  it('returns the token to the inviter, and stores only a digest', async () => {
    const { caller, ops } = makeCaller([[invitationRow()]], 'admin');
    const result = await caller.create({ email: 'Ada@Example.com ', role: 'member' });

    expect(result.token.length).toBeGreaterThan(20);
    const insert = ops.find((op) => op.kind === 'insert');
    expect(insert?.values[0]?.token).not.toBe(result.token);
    // Normalised before it is stored, so acceptance compares like with like.
    expect(insert?.values[0]?.email).toBe('ada@example.com');
  });

  it('lets an owner invite an owner', async () => {
    const { caller } = makeCaller([[invitationRow({ role: 'owner' })]], 'owner');
    const result = await caller.create({ email: 'cofounder@example.com', role: 'owner' });
    expect(result.invitation.role).toBe('owner');
  });
});

describe('revoking', () => {
  it('only touches a pending invitation in this workspace', async () => {
    const { caller, ops } = makeCaller([[invitationRow({ status: 'revoked' })]], 'admin');
    await caller.revoke({ id: INVITATION_ID });

    const update = ops.find((op) => op.kind === 'update');
    expect(update?.where).toContain('workspace_id');
    expect(update?.params).toContain('pending');
  });
});
