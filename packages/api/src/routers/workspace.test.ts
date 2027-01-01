import { type RealtimeEvent, createInMemoryBus, topics } from '@stoop/realtime';
import { describe, expect, it } from 'vitest';
import {
  OTHER_USER_ID,
  OTHER_WORKSPACE_ID,
  USER_ID,
  WORKSPACE_ID,
  createFakeDb,
  fakeContext,
} from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { workspaceRouter } from './workspace.js';

/**
 * Workspaces are the tenancy root, so the guarantees here are the ones that
 * decide whether a caller can see or strand a tenant:
 *
 *  - a non-member learns nothing, not even that the workspace exists;
 *  - `list` is bounded by the caller's own membership, and by that membership
 *    still being active;
 *  - the last owner cannot be demoted or removed, on either path, because a
 *    workspace with no owner cannot be recovered through the product.
 */

function makeCaller(options: Parameters<typeof createFakeDb>[0] = {}) {
  const fake = createFakeDb(options);
  return { ...fake, caller: createCallerFactory(workspaceRouter)(fakeContext(fake.db)) };
}

/** Every column `list` and `byId` project. A short row would be a fixture bug. */
function workspaceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: WORKSPACE_ID,
    organizationId: null,
    name: 'Acme',
    slug: 'acme',
    description: null,
    logoUrl: null,
    timezone: 'UTC',
    createdAt: new Date('2026-01-01'),
    role: 'admin',
    joinedAt: new Date('2026-01-01'),
    ...overrides,
  };
}

describe('discoverability', () => {
  it('tells a non-member the workspace does not exist rather than that they are forbidden', async () => {
    // FORBIDDEN would confirm the id is real, which is how workspace ids become
    // enumerable. `workspace:read` is held by every role, so the only thing
    // standing between a stranger and that confirmation is this code.
    const { caller, queriesRun } = makeCaller({ member: false });

    await expect(caller.byId({ id: WORKSPACE_ID })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    // Rejected before the procedure body ran, so nothing about the workspace
    // was read at all.
    expect(queriesRun()).toBe(0);
  });

  it('will not return a workspace the caller is not joined to, even by exact id', async () => {
    const { caller, ops } = makeCaller({ replies: [[]] });

    await expect(caller.byId({ id: OTHER_WORKSPACE_ID })).rejects.toMatchObject({
      cause: { code: 'NOT_FOUND' },
    });

    // The read is not "fetch the workspace and hope"; it is joined to the
    // caller's own membership row, so an id from elsewhere cannot match.
    const read = ops[0];
    expect(read?.joins.map((j) => j.table)).toEqual(['workspaces']);
    expect(read?.where).toMatch(/"workspaces"\."id" = \$\d/);
    expect(read?.where).toMatch(/"members"\."user_id" = \$\d/);
    expect(read?.params).toContain(OTHER_WORKSPACE_ID);
    expect(read?.params).toContain(USER_ID);
  });
});

describe('workspace.list', () => {
  it('is bounded by the calling user, not by anything on the wire', async () => {
    const { caller, ops } = makeCaller({ replies: [[workspaceRow()]] });

    const result = await caller.list({ workspaceId: WORKSPACE_ID });

    expect(result.workspaces).toHaveLength(1);
    expect(result.workspaces[0]?.id).toBe(WORKSPACE_ID);
    expect(ops[0]?.where).toMatch(/"members"\."user_id" = \$\d/);
    expect(ops[0]?.params).toContain(USER_ID);
  });

  it('excludes deactivated memberships and deleted workspaces', async () => {
    // A deactivated member keeps their row for attribution. If this predicate
    // is dropped they keep the workspace in their sidebar too.
    const { caller, ops } = makeCaller({ replies: [[]] });

    await caller.list({});

    expect(ops[0]?.where).toContain('"members"."deactivated_at" is null');
    expect(ops[0]?.where).toContain('"workspaces"."deleted_at" is null');
  });
});

describe('the last owner', () => {
  it('cannot be demoted, and the demotion is not attempted', async () => {
    const { caller, queriesRun } = makeCaller({
      role: 'owner',
      replies: [
        [{ role: 'owner' }], // the target
        [{ owners: 1 }], // active owners in the workspace
      ],
    });

    await expect(
      caller.updateMemberRole({ userId: OTHER_USER_ID, role: 'admin' }),
    ).rejects.toMatchObject({
      cause: { code: 'CONFLICT', details: { reason: 'last_owner' } },
    });

    // Two queries: the lookup and the count. No third — the write never ran.
    expect(queriesRun()).toBe(2);
  });

  it('cannot be removed either — the guard is on both paths, not just demotion', async () => {
    const { caller, queriesRun } = makeCaller({
      role: 'owner',
      replies: [[{ role: 'owner' }], [{ owners: 1 }]],
    });

    await expect(caller.removeMember({ userId: OTHER_USER_ID })).rejects.toMatchObject({
      cause: { code: 'CONFLICT', details: { reason: 'last_owner' } },
    });
    expect(queriesRun()).toBe(2);
  });

  it('counts only owners who are still active', async () => {
    const { caller, ops } = makeCaller({
      role: 'owner',
      replies: [[{ role: 'owner' }], [{ owners: 1 }]],
    });

    await expect(caller.removeMember({ userId: OTHER_USER_ID })).rejects.toMatchObject({
      cause: { code: 'CONFLICT' },
    });

    const counted = ops[1];
    expect(counted?.table).toBe('members');
    expect(counted?.where).toContain('"members"."deactivated_at" is null');
    expect(counted?.params).toContain('owner');
    expect(counted?.params).toContain(WORKSPACE_ID);
  });

  it('is demotable once a second owner exists', async () => {
    const { caller, ops } = makeCaller({
      role: 'owner',
      replies: [[{ role: 'owner' }], [{ owners: 2 }], [{ userId: OTHER_USER_ID, role: 'admin' }]],
    });

    await expect(
      caller.updateMemberRole({ userId: OTHER_USER_ID, role: 'admin' }),
    ).resolves.toEqual({ userId: OTHER_USER_ID, role: 'admin' });
    expect(ops[2]?.set?.role).toBe('admin');
  });
});

describe('who is an owner', () => {
  it.each([
    ['makes an owner', 'member', 'owner'],
    ['demotes one', 'owner', 'admin'],
  ] as const)('is not for an admin to change: %s', async (_case, from, to) => {
    const { caller, queriesRun } = makeCaller({ role: 'admin', replies: [[{ role: from }]] });

    await expect(
      caller.updateMemberRole({ userId: OTHER_USER_ID, role: to }),
    ).rejects.toMatchObject({ cause: { code: 'FORBIDDEN' } });
    // The lookup only: no write.
    expect(queriesRun()).toBe(1);
  });

  it('is not for an admin to change by removing one', async () => {
    const { caller, queriesRun } = makeCaller({ role: 'admin', replies: [[{ role: 'owner' }]] });

    await expect(caller.removeMember({ userId: OTHER_USER_ID })).rejects.toMatchObject({
      cause: { code: 'FORBIDDEN' },
    });
    expect(queriesRun()).toBe(1);
  });

  it('is for an owner to change', async () => {
    const { caller } = makeCaller({
      role: 'owner',
      replies: [[{ role: 'admin' }], [{ userId: OTHER_USER_ID, role: 'owner' }]],
    });

    await expect(
      caller.updateMemberRole({ userId: OTHER_USER_ID, role: 'owner' }),
    ).resolves.toEqual({ userId: OTHER_USER_ID, role: 'owner' });
  });
});

describe('workspace.updateMemberRole', () => {
  it('does not count owners when the target is not one', async () => {
    const { caller, queriesRun } = makeCaller({
      replies: [[{ role: 'member' }], [{ userId: OTHER_USER_ID, role: 'admin' }]],
    });

    await caller.updateMemberRole({ userId: OTHER_USER_ID, role: 'admin' });

    // Lookup then write. Skipping the count for a non-owner is what keeps a
    // routine promotion off the owner index.
    expect(queriesRun()).toBe(2);
  });

  it('short-circuits when the member already holds the role', async () => {
    const { caller, queriesRun } = makeCaller({ replies: [[{ role: 'admin' }]] });

    await expect(
      caller.updateMemberRole({ userId: OTHER_USER_ID, role: 'admin' }),
    ).resolves.toEqual({ userId: OTHER_USER_ID, role: 'admin' });
    expect(queriesRun()).toBe(1);
  });

  it('reports a user who is not in this workspace as not found', async () => {
    const { caller } = makeCaller({ replies: [[]] });

    await expect(
      caller.updateMemberRole({ userId: OTHER_USER_ID, role: 'admin' }),
    ).rejects.toMatchObject({ cause: { code: 'NOT_FOUND' } });
  });
});

describe('workspace.removeMember', () => {
  it('tells the socket servers, so the removed person is cut off at once', async () => {
    const fake = createFakeDb({ replies: [[{ role: 'member' }], [{ userId: OTHER_USER_ID }]] });
    const bus = createInMemoryBus();
    const announced: RealtimeEvent[] = [];
    await bus.subscribe(topics.membership(WORKSPACE_ID), (event) => announced.push(event));
    const caller = createCallerFactory(workspaceRouter)(fakeContext(fake.db, { bus }));

    await caller.removeMember({ userId: OTHER_USER_ID });

    expect(announced).toHaveLength(1);
    expect(announced[0]).toMatchObject({
      type: 'member.removed',
      payload: { userId: OTHER_USER_ID },
    });
  });

  it('deactivates the membership rather than deleting the row', async () => {
    // The row is what attributes past work to a person; access is revoked by
    // `deactivated_at`, which the membership lookup in trpc.ts already honours.
    const { caller, ops } = makeCaller({
      replies: [[{ role: 'member' }], [{ userId: OTHER_USER_ID }]],
    });

    await expect(caller.removeMember({ userId: OTHER_USER_ID })).resolves.toEqual({
      userId: OTHER_USER_ID,
      removed: true,
    });

    const write = ops[1];
    expect(write?.kind).toBe('update');
    expect(write?.set?.deactivatedAt).toBeInstanceOf(Date);
    expect(ops.some((op) => op.kind === 'delete')).toBe(false);
  });

  it('scopes the write to the membership row in this workspace', async () => {
    const { caller, ops } = makeCaller({
      replies: [[{ role: 'member' }], [{ userId: OTHER_USER_ID }]],
    });

    await caller.removeMember({ userId: OTHER_USER_ID });

    expect(ops[1]?.params).toContain(WORKSPACE_ID);
    expect(ops[1]?.params).toContain(OTHER_USER_ID);
  });
});

/* -------------------------------------------------------------------------- */
/*  Status and do-not-disturb                                                  */
/* -------------------------------------------------------------------------- */

describe('a member’s own status', () => {
  it('writes onto the caller’s row, never anyone else’s', async () => {
    // No input names a user. This proves the predicate rather than trusting
    // that nobody adds one later.
    const { caller, ops } = makeCaller({
      replies: [[{ statusEmoji: '🌴', statusText: 'On leave', statusExpiresAt: null }]],
    });
    await caller.setStatus({ emoji: '🌴', text: 'On leave' });

    const update = ops.find((op) => op.kind === 'update');
    expect(update?.where).toContain('user_id');
    expect(update?.params).toContain(USER_ID);
  });

  it('clears with an explicit null rather than an omission', async () => {
    // `undefined` means "leave it alone" and `null` means "clear it". Collapsing
    // the two makes clearing a status impossible.
    const { caller, ops } = makeCaller({
      replies: [[{ statusEmoji: null, statusText: null, statusExpiresAt: null }]],
    });
    await caller.setStatus({ emoji: null, text: null });

    const update = ops.find((op) => op.kind === 'update');
    expect(update?.set).toMatchObject({ statusEmoji: null, statusText: null });
  });

  it('refuses an expiry that has already passed', async () => {
    const { caller } = makeCaller();
    await expect(
      caller.setStatus({ text: 'Back soon', expiresAt: new Date('2020-01-01') }),
    ).rejects.toMatchObject({ cause: { code: 'VALIDATION_FAILED' } });
  });

  it('refuses an expiry further out than a week', async () => {
    // A status set to clear in 2041 is one nobody will remember setting, which
    // is the same as never clearing — and reads as deliberate to everyone else.
    const { caller } = makeCaller();
    const distant = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);
    await expect(caller.setStatus({ text: 'Away', expiresAt: distant })).rejects.toMatchObject({
      cause: { code: 'VALIDATION_FAILED' },
    });
  });

  it('refuses a call that changes nothing', async () => {
    const { caller } = makeCaller();
    await expect(caller.setStatus({})).rejects.toMatchObject({
      cause: { code: 'VALIDATION_FAILED' },
    });
  });
});

describe('do not disturb', () => {
  it('sets the pause on the caller’s own row', async () => {
    const { caller, ops } = makeCaller({ replies: [[{ dndUntil: new Date('2030-01-01') }]] });
    await caller.setDoNotDisturb({ until: new Date(Date.now() + 60_000) });

    const update = ops.find((op) => op.kind === 'update');
    expect(update?.params).toContain(USER_ID);
  });

  it('ends the pause with null', async () => {
    const { caller, ops } = makeCaller({ replies: [[{ dndUntil: null }]] });
    await caller.setDoNotDisturb({ until: null });

    expect(ops.find((op) => op.kind === 'update')?.set).toMatchObject({ dndUntil: null });
  });

  it('refuses a time in the past, which would be a pause that never started', async () => {
    const { caller } = makeCaller();
    await expect(caller.setDoNotDisturb({ until: new Date('2020-01-01') })).rejects.toMatchObject({
      cause: { code: 'VALIDATION_FAILED' },
    });
  });
});
