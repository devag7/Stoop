import type { Database } from '@sprintwire/db';
import { AppError, type Role } from '@sprintwire/shared';
import { describe, expect, it } from 'vitest';

import {
  acceptInvitation,
  changeMemberRole,
  deactivateMember,
  hashInvitationToken,
  inviteMember,
  lastOwnerError,
} from './organization.js';

/**
 * The invariant under test is "a workspace always has at least one owner".
 * Losing it produces a workspace nobody can rename, delete or hand over, since
 * `owner` is the only role that can grant `owner` — an unrecoverable state that
 * no later migration can repair without manual SQL.
 */

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
const OWNER_ID = '22222222-2222-4222-8222-222222222222';
const SECOND_OWNER_ID = '33333333-3333-4333-8333-333333333333';
const MEMBER_ID = '44444444-4444-4444-8444-444444444444';
const INVITER_ID = '55555555-5555-4555-8555-555555555555';

const NOW = new Date('2026-01-01T00:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

interface MemberRow {
  id: string;
  userId: string;
  role: Role;
}

interface SelectChain {
  from: () => SelectChain;
  where: () => SelectChain;
  limit: () => Promise<unknown[]>;
  for: () => Promise<unknown[]>;
}

/**
 * A transaction stand-in that replays queued result sets in call order.
 *
 * `lockMembership` reads the owner set (`FOR UPDATE`) and then the target
 * member, so the queue is [owners, member].
 */
function makeMembershipDb(owners: MemberRow[], member: MemberRow | undefined) {
  const updates: Record<string, unknown>[] = [];
  const queue: unknown[][] = [owners, member ? [member] : []];
  let index = 0;
  const next = (): unknown[] => queue[index++] ?? [];

  const chain = (): SelectChain => {
    const self: SelectChain = {
      from: () => self,
      where: () => self,
      limit: async () => next(),
      for: async () => next(),
    };
    return self;
  };

  const tx = {
    select: () => chain(),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        updates.push(values);
        return {
          where: () => ({ returning: async () => [{ ...member, ...values }] }),
        };
      },
    }),
  };

  const db = {
    transaction: async (callback: (tx: unknown) => Promise<unknown>) => callback(tx),
  } as unknown as Database;

  return { db, updates };
}

describe('lastOwnerError', () => {
  it('is a typed AppError, not a bare throw', () => {
    const error = lastOwnerError(WORKSPACE_ID, OWNER_ID);

    expect(error).toBeInstanceOf(AppError);
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe('CONFLICT');
    expect(error.status).toBe(409);
    expect(error.details).toMatchObject({ reason: 'last_owner', workspaceId: WORKSPACE_ID });
    // The message is shown to a person and has to tell them what to do next.
    expect(error.message).toMatch(/owner/i);
  });
});

describe('changeMemberRole', () => {
  const soleOwner: MemberRow = { id: 'm1', userId: OWNER_ID, role: 'owner' };

  it('refuses to demote the last owner', async () => {
    const { db, updates } = makeMembershipDb([soleOwner], soleOwner);

    const failure = changeMemberRole(db, {
      workspaceId: WORKSPACE_ID,
      userId: OWNER_ID,
      role: 'admin',
    });

    await expect(failure).rejects.toBeInstanceOf(AppError);
    await expect(failure).rejects.toMatchObject({
      code: 'CONFLICT',
      details: { reason: 'last_owner' },
    });
    // Nothing was written — the guard runs before the update, not after.
    expect(updates).toHaveLength(0);
  });

  it('refuses to demote the last owner all the way to guest', async () => {
    const { db } = makeMembershipDb([soleOwner], soleOwner);

    await expect(
      changeMemberRole(db, { workspaceId: WORKSPACE_ID, userId: OWNER_ID, role: 'guest' }),
    ).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'last_owner' } });
  });

  it('allows demoting an owner when another owner remains', async () => {
    const second: MemberRow = { id: 'm2', userId: SECOND_OWNER_ID, role: 'owner' };
    const { db, updates } = makeMembershipDb([soleOwner, second], soleOwner);

    await expect(
      changeMemberRole(db, { workspaceId: WORKSPACE_ID, userId: OWNER_ID, role: 'admin' }),
    ).resolves.toMatchObject({ role: 'admin' });
    expect(updates).toEqual([{ role: 'admin' }]);
  });

  it('treats re-asserting owner on the last owner as a no-op, not a violation', async () => {
    const { db } = makeMembershipDb([soleOwner], soleOwner);

    await expect(
      changeMemberRole(db, { workspaceId: WORKSPACE_ID, userId: OWNER_ID, role: 'owner' }),
    ).resolves.toMatchObject({ role: 'owner' });
  });

  it('promotes an ordinary member without consulting the owner count', async () => {
    const member: MemberRow = { id: 'm3', userId: MEMBER_ID, role: 'member' };
    const { db, updates } = makeMembershipDb([soleOwner], member);

    await expect(
      changeMemberRole(db, { workspaceId: WORKSPACE_ID, userId: MEMBER_ID, role: 'admin' }),
    ).resolves.toMatchObject({ role: 'admin' });
    expect(updates).toEqual([{ role: 'admin' }]);
  });

  it('reports a missing membership as not found', async () => {
    const { db } = makeMembershipDb([soleOwner], undefined);

    await expect(
      changeMemberRole(db, { workspaceId: WORKSPACE_ID, userId: MEMBER_ID, role: 'admin' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('rejects a malformed request before it reaches the database', async () => {
    const { db } = makeMembershipDb([soleOwner], soleOwner);

    await expect(
      changeMemberRole(db, { workspaceId: 'not-a-uuid', userId: OWNER_ID, role: 'admin' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});

describe('deactivateMember', () => {
  const soleOwner: MemberRow = { id: 'm1', userId: OWNER_ID, role: 'owner' };

  it('refuses to deactivate the last owner', async () => {
    const { db, updates } = makeMembershipDb([soleOwner], soleOwner);

    await expect(
      deactivateMember(db, { workspaceId: WORKSPACE_ID, userId: OWNER_ID }, NOW),
    ).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'last_owner' } });
    expect(updates).toHaveLength(0);
  });

  it('allows deactivating an owner when another owner remains', async () => {
    const second: MemberRow = { id: 'm2', userId: SECOND_OWNER_ID, role: 'owner' };
    const { db, updates } = makeMembershipDb([soleOwner, second], soleOwner);

    await deactivateMember(db, { workspaceId: WORKSPACE_ID, userId: OWNER_ID }, NOW);
    expect(updates).toEqual([{ deactivatedAt: NOW }]);
  });

  it('allows deactivating a non-owner', async () => {
    const member: MemberRow = { id: 'm3', userId: MEMBER_ID, role: 'member' };
    const { db, updates } = makeMembershipDb([soleOwner], member);

    await deactivateMember(db, { workspaceId: WORKSPACE_ID, userId: MEMBER_ID }, NOW);
    expect(updates).toEqual([{ deactivatedAt: NOW }]);
  });
});

/* -------------------------------------------------------------------------- */
/*  Invitations                                                                */
/* -------------------------------------------------------------------------- */

function makeInviteDb() {
  const inserted: Record<string, unknown>[] = [];
  const db = {
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        inserted.push(values);
        return { returning: async () => [{ id: 'i1', status: 'pending', ...values }] };
      },
    }),
  } as unknown as Database;
  return { db, inserted };
}

describe('inviteMember', () => {
  it('stores a digest and returns the plaintext exactly once', async () => {
    const { db, inserted } = makeInviteDb();

    const result = await inviteMember(
      db,
      { workspaceId: WORKSPACE_ID, email: 'Dev@Example.com', invitedById: INVITER_ID },
      NOW,
    );

    const row = inserted[0];
    if (!row) throw new Error('expected an inserted invitation');

    expect(row.token).toBe(hashInvitationToken(result.token));
    expect(row.token).not.toBe(result.token);
    expect(JSON.stringify(row)).not.toContain(result.token);
    // The returned summary carries no token column at all.
    expect(result.invitation).not.toHaveProperty('token');
  });

  it('normalizes the invited address and always sets an expiry', async () => {
    const { db, inserted } = makeInviteDb();

    await inviteMember(
      db,
      { workspaceId: WORKSPACE_ID, email: '  Dev@Example.com ', invitedById: INVITER_ID },
      NOW,
    );

    const row = inserted[0];
    if (!row) throw new Error('expected an inserted invitation');
    expect(row.email).toBe('dev@example.com');
    expect(row.expiresAt).toBeInstanceOf(Date);
    expect((row.expiresAt as Date).getTime()).toBeGreaterThan(NOW.getTime());
    expect(row.role).toBe('member');
  });
});

interface StoredInvitation {
  id: string;
  workspaceId: string;
  email: string;
  role: Role;
  status: string;
  teamIds: string[];
  invitedById: string;
  expiresAt: Date;
}

/** `consumed` is what the single-use UPDATE returns: one row, or none. */
/** The default channels `joinDefaultChannels` finds: #general. */
const GENERAL_ID = '00000000-0000-4000-8000-0000000000c1';

function makeAcceptDb(invitation: StoredInvitation | undefined, consumed: boolean) {
  const updates: Record<string, unknown>[] = [];
  const inserted: unknown[] = [];
  const chain = (): SelectChain & PromiseLike<unknown[]> => {
    const self: SelectChain & PromiseLike<unknown[]> = {
      from: () => self,
      where: () => self,
      limit: async () => (invitation ? [invitation] : []),
      for: async () => (invitation ? [invitation] : []),
      // Awaited without `.limit()`: the default-channel lookup.
      // biome-ignore lint/suspicious/noThenProperty: standing in for drizzle's awaitable builder.
      then: (resolve, reject) => Promise.resolve([{ id: GENERAL_ID }]).then(resolve, reject),
    };
    return self;
  };

  const tx = {
    // The scope juggling around the default-channel join.
    execute: async () => [{ scope: invitation?.workspaceId ?? null }],
    select: () => chain(),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        updates.push(values);
        return {
          // Drizzle's builder is awaitable on its own *and* carries `.returning()`.
          // The expiry path awaits it without asking for rows back, so a real
          // promise is handed back with `returning` hung off it.
          where: () => {
            const pending = Promise.resolve(undefined) as Promise<undefined> & {
              returning: () => Promise<unknown[]>;
            };
            pending.returning = async () => (consumed ? [{ id: invitation?.id }] : []);
            return pending;
          },
        };
      },
    }),
    insert: () => ({
      values: (values: Record<string, unknown> | Record<string, unknown>[]) => {
        inserted.push(values);
        return {
          onConflictDoUpdate: () => ({
            returning: async () => [{ id: 'm9', ...(Array.isArray(values) ? {} : values) }],
          }),
          onConflictDoNothing: async () => undefined,
        };
      },
    }),
  };

  const db = {
    transaction: async (callback: (tx: unknown) => Promise<unknown>) => callback(tx),
  } as unknown as Database;

  return { db, updates, inserted };
}

function pendingInvitation(overrides: Partial<StoredInvitation> = {}): StoredInvitation {
  return {
    id: 'i1',
    workspaceId: WORKSPACE_ID,
    email: 'dev@example.com',
    role: 'member',
    status: 'pending',
    teamIds: [],
    invitedById: INVITER_ID,
    expiresAt: new Date(NOW.getTime() + 7 * DAY),
    ...overrides,
  };
}

describe('acceptInvitation', () => {
  const input = { token: 'plaintext-invite-token', userId: MEMBER_ID, email: 'dev@example.com' };

  it('seats the invitee when the invitation is live', async () => {
    const { db } = makeAcceptDb(pendingInvitation(), true);

    await expect(acceptInvitation(db, input, NOW)).resolves.toMatchObject({
      workspaceId: WORKSPACE_ID,
      userId: MEMBER_ID,
      role: 'member',
    });
  });

  it('puts the invitee into #general in the same transaction', async () => {
    // A new member who lands in an empty sidebar has nowhere to say hello.
    const { db, inserted } = makeAcceptDb(pendingInvitation(), true);

    await acceptInvitation(db, input, NOW);

    expect(inserted).toContainEqual([
      expect.objectContaining({ channelId: GENERAL_ID, userId: MEMBER_ID, role: 'member' }),
    ]);
  });

  it('is single-use — a second redemption consumes nothing and is refused', async () => {
    const { db } = makeAcceptDb(pendingInvitation(), false);

    await expect(acceptInvitation(db, input, NOW)).rejects.toMatchObject({
      code: 'CONFLICT',
      details: { reason: 'already_used' },
    });
  });

  it('refuses an expired invitation and marks it expired', async () => {
    const { db, updates } = makeAcceptDb(
      pendingInvitation({ expiresAt: new Date(NOW.getTime() - 1) }),
      true,
    );

    await expect(acceptInvitation(db, input, NOW)).rejects.toMatchObject({
      code: 'CONFLICT',
      details: { reason: 'expired' },
    });
    expect(updates).toEqual([{ status: 'expired' }]);
  });

  it('refuses an unknown token', async () => {
    const { db } = makeAcceptDb(undefined, false);

    await expect(acceptInvitation(db, input, NOW)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('refuses a token redeemed by a different address', async () => {
    const { db } = makeAcceptDb(pendingInvitation({ email: 'someone@else.com' }), true);

    await expect(acceptInvitation(db, input, NOW)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
