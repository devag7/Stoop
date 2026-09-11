import { randomUUID } from 'node:crypto';

import {
  type Database,
  accounts,
  closeDb,
  createDb,
  eq,
  invitations,
  members,
  organizations,
  users,
  withWorkspaceScope,
  workspaces,
} from '@sprintwire/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createAuth } from './auth.js';
import { inviteMember } from './organization.js';
import { type RedeemAuthContext, redeemInvitation } from './redeem.js';

/**
 * Redeeming an invitation as a new account, against a real Postgres and a real
 * better-auth instance.
 *
 * Integration rather than unit because every property worth asserting lives
 * across a boundary a fake would agree with: the row-level security that hides
 * `invitations` from an unscoped query, better-auth's password hasher producing
 * a hash its own sign-in accepts, and the membership insert landing under the
 * workspace's policy.
 */

const ADMIN_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

async function probe(url: string | undefined): Promise<string | null> {
  if (!url) return 'neither TEST_DATABASE_URL nor DATABASE_URL is set';
  let db: Database | undefined;
  try {
    db = createDb(url);
    await db.execute('select 1');
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    if (db) await closeDb(db);
  }
}

const unreachable = await probe(ADMIN_URL);

if (unreachable) {
  console.warn(
    `\nSKIPPED: packages/auth/src/redeem.integration.test.ts needs a real Postgres.\n  reason: ${unreachable}\n`,
  );
}

const PASSWORD = 'correct horse battery staple';

describe.skipIf(Boolean(unreachable))('redeeming an invitation as a new account', () => {
  let db: Database;
  let auth: ReturnType<typeof createAuth>;
  let context: RedeemAuthContext;
  const ownerId = randomUUID();
  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  const tag = randomUUID().slice(0, 8);
  const created: string[] = [];

  beforeAll(async () => {
    db = createDb(ADMIN_URL as string);
    auth = createAuth({
      db,
      env: {
        ...process.env,
        BETTER_AUTH_SECRET:
          process.env.BETTER_AUTH_SECRET ?? 'test-secret-that-is-long-enough-000000',
        APP_URL: process.env.APP_URL ?? 'http://localhost:3000',
      },
    });
    context = (await auth.$context) as unknown as RedeemAuthContext;

    await db.insert(users).values({
      id: ownerId,
      name: 'Owner',
      email: `owner-${tag}@redeem.test`,
      emailVerified: true,
    });
    await db
      .insert(organizations)
      .values({ id: organizationId, name: `Redeem ${tag}`, slug: `redeem-${tag}`, ownerId });
    await db.insert(workspaces).values({
      id: workspaceId,
      organizationId,
      name: `Redeem ${tag}`,
      slug: `redeem-${tag}`,
      createdById: ownerId,
    });
    await withWorkspaceScope(db, workspaceId, (tx) =>
      tx.insert(members).values({ workspaceId, userId: ownerId, role: 'owner' }),
    );
  });

  afterAll(async () => {
    if (!db) return;
    for (const id of created) await db.delete(users).where(eq(users.id, id));
    await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    await db.delete(organizations).where(eq(organizations.id, organizationId));
    await db.delete(users).where(eq(users.id, ownerId));
    await closeDb(db);
  });

  async function invite(email: string, ttlMs?: number) {
    return withWorkspaceScope(db, workspaceId, (tx) =>
      inviteMember(tx as unknown as Database, {
        workspaceId,
        email,
        role: 'member',
        invitedById: ownerId,
        ...(ttlMs ? { ttlMs } : {}),
      }),
    );
  }

  it('creates a verified account that can sign in, and makes it a member', async () => {
    const email = `new-${tag}@redeem.test`;
    const { token } = await invite(email);

    const result = await redeemInvitation(db, context, {
      workspaceId,
      token,
      name: 'Ada Lovelace',
      email,
      password: PASSWORD,
    });
    created.push(result.userId);

    const [user] = await db.select().from(users).where(eq(users.id, result.userId));
    expect(user?.emailVerified).toBe(true);

    // The password works through better-auth's own sign-in — the only proof
    // that the hash and the account row are the shape it expects.
    const signIn = await auth.api.signInEmail({ body: { email, password: PASSWORD } });
    expect(signIn.user.id).toBe(result.userId);

    const membership = await withWorkspaceScope(db, workspaceId, (tx) =>
      tx.select({ role: members.role }).from(members).where(eq(members.userId, result.userId)),
    );
    expect(membership[0]?.role).toBe('member');

    const [invitation] = await withWorkspaceScope(db, workspaceId, (tx) =>
      tx
        .select({ status: invitations.status })
        .from(invitations)
        .where(eq(invitations.email, email)),
    );
    expect(invitation?.status).toBe('accepted');
  });

  it('refuses the token a second time', async () => {
    const email = `twice-${tag}@redeem.test`;
    const { token } = await invite(email);
    const first = await redeemInvitation(db, context, {
      workspaceId,
      token,
      name: 'Once',
      email,
      password: PASSWORD,
    });
    created.push(first.userId);

    await expect(
      redeemInvitation(db, context, {
        workspaceId,
        token,
        name: 'Twice',
        email,
        password: PASSWORD,
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('refuses a different address than the one invited', async () => {
    const { token } = await invite(`right-${tag}@redeem.test`);
    await expect(
      redeemInvitation(db, context, {
        workspaceId,
        token,
        name: 'Mallory',
        email: `wrong-${tag}@redeem.test`,
        password: PASSWORD,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('refuses an address that already has an account, rather than taking it over', async () => {
    const email = `owner-${tag}@redeem.test`;
    // The owner row above has no credential account, but it exists — which is
    // exactly the case: a new password must not be attached to somebody else.
    const { token } = await invite(email);
    await expect(
      redeemInvitation(db, context, {
        workspaceId,
        token,
        name: 'Owner',
        email,
        password: PASSWORD,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    const credentials = await db.select().from(accounts).where(eq(accounts.userId, ownerId));
    expect(credentials).toHaveLength(0);
  });

  it('refuses a token from another workspace, even a real one', async () => {
    const email = `elsewhere-${tag}@redeem.test`;
    const { token } = await invite(email);
    await expect(
      redeemInvitation(db, context, {
        workspaceId: randomUUID(),
        token,
        name: 'Elsewhere',
        email,
        password: PASSWORD,
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('refuses an expired invitation', async () => {
    const email = `late-${tag}@redeem.test`;
    const { token } = await invite(email, 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await expect(
      redeemInvitation(db, context, {
        workspaceId,
        token,
        name: 'Late',
        email,
        password: PASSWORD,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});
