import { randomUUID } from 'node:crypto';

import {
  type Database,
  type GoTrueAdmin,
  closeDb,
  createDb,
  createGoTrueAdmin,
  eq,
  invitations,
  members,
  organizations,
  serviceRoleToken,
  users,
  withWorkspaceScope,
  workspaces,
} from '@stoop/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { inviteMember } from './organization.js';
import { redeemInvitation } from './redeem.js';

/**
 * Redeeming an invitation as a new account, against a real Postgres and a real
 * GoTrue.
 *
 * Integration rather than unit because every property worth asserting lives
 * across a boundary a fake would agree with: the row-level security that hides
 * `invitations` from an unscoped query, GoTrue creating an account its own
 * password grant accepts, the profile trigger making the `users` row, and the
 * membership insert landing under the workspace's policy.
 *
 * Needs the setup `packages/db/src/auth-profile.integration.test.ts` describes.
 */

const ADMIN_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const GOTRUE_URL = process.env.TEST_GOTRUE_URL;
const JWT_SECRET = process.env.TEST_GOTRUE_JWT_SECRET;

async function probe(url: string | undefined): Promise<string | null> {
  if (!url) return 'neither TEST_DATABASE_URL nor DATABASE_URL is set';
  if (!GOTRUE_URL || !JWT_SECRET) return 'TEST_GOTRUE_URL and TEST_GOTRUE_JWT_SECRET are not set';
  let db: Database | undefined;
  try {
    db = createDb(url);
    await db.execute('select 1');
    const health = await fetch(`${GOTRUE_URL}/health`);
    return health.ok ? null : `GoTrue answered ${health.status} on /health`;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    if (db) await closeDb(db);
  }
}

const unreachable = await probe(ADMIN_URL);

if (unreachable) {
  console.warn(
    `\nSKIPPED: packages/auth/src/redeem.integration.test.ts needs Postgres and a real GoTrue.\n  reason: ${unreachable}\n\n  Redeeming an invitation was NOT verified.\n`,
  );
}

const PASSWORD = 'correct horse battery staple';

describe.skipIf(Boolean(unreachable))('redeeming an invitation as a new account', () => {
  let db: Database;
  let gotrue: GoTrueAdmin;
  const ownerId = randomUUID();
  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  const tag = randomUUID().slice(0, 8);
  const created: string[] = [];

  beforeAll(async () => {
    db = createDb(ADMIN_URL as string);
    gotrue = createGoTrueAdmin({
      url: GOTRUE_URL as string,
      token: () => serviceRoleToken(JWT_SECRET as string),
    });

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
    for (const id of created) {
      await gotrue.deleteUser(id).catch(() => {});
      await db.delete(users).where(eq(users.id, id));
    }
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

    const result = await redeemInvitation(db, gotrue, {
      workspaceId,
      token,
      name: 'Ada Lovelace',
      email,
      password: PASSWORD,
    });
    created.push(result.userId);

    const [user] = await db.select().from(users).where(eq(users.id, result.userId));
    expect(user?.emailVerified).toBe(true);

    expect(user?.name).toBe('Ada Lovelace');

    // The password works through GoTrue's own sign-in.
    const signIn = await fetch(`${GOTRUE_URL}/token?grant_type=password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(signIn.status).toBe(200);
    expect(((await signIn.json()) as { user: { id: string } }).user.id).toBe(result.userId);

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
    const first = await redeemInvitation(db, gotrue, {
      workspaceId,
      token,
      name: 'Once',
      email,
      password: PASSWORD,
    });
    created.push(first.userId);

    await expect(
      redeemInvitation(db, gotrue, {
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
      redeemInvitation(db, gotrue, {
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
      redeemInvitation(db, gotrue, {
        workspaceId,
        token,
        name: 'Owner',
        email,
        password: PASSWORD,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    // And GoTrue was never asked.
    const [gotrueUsers] = await db.execute<{ n: number }>(
      `select count(*)::int as n from auth.users where email = '${email}'`,
    );
    expect(gotrueUsers?.n).toBe(0);
  });

  it('refuses an address GoTrue already has, even before Stoop has its profile', async () => {
    const email = `gotrue-only-${tag}@redeem.test`;
    const existing = await gotrue.createUser({ email, password: PASSWORD, emailConfirm: true });
    created.push(existing.id);
    await db.delete(users).where(eq(users.id, existing.id));

    const { token } = await invite(email);
    await expect(
      redeemInvitation(db, gotrue, {
        workspaceId,
        token,
        name: 'Again',
        email,
        password: PASSWORD,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('refuses a short password before creating anything', async () => {
    const email = `short-${tag}@redeem.test`;
    const { token } = await invite(email);
    await expect(
      redeemInvitation(db, gotrue, {
        workspaceId,
        token,
        name: 'Short',
        email,
        password: 'tooshort',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('removes the new account again when joining fails', async () => {
    const email = `race-${tag}@redeem.test`;
    const { token } = await invite(email);
    // The invitation is revoked in the moment between the account being made
    // and the person joining: the account must not be left behind.
    const racing: GoTrueAdmin = {
      ...gotrue,
      async createUser(input) {
        const user = await gotrue.createUser(input);
        created.push(user.id);
        await withWorkspaceScope(db, workspaceId, (tx) =>
          tx.update(invitations).set({ status: 'revoked' }).where(eq(invitations.email, email)),
        );
        return user;
      },
    };
    await expect(
      redeemInvitation(db, racing, {
        workspaceId,
        token,
        name: 'Racer',
        email,
        password: PASSWORD,
      }),
    ).rejects.toBeDefined();

    const [left] = await db.execute<{ n: number }>(
      `select count(*)::int as n from auth.users where email = '${email}'`,
    );
    expect(left?.n).toBe(0);
    const profiles = await db.select().from(users).where(eq(users.email, email));
    expect(profiles).toHaveLength(0);
  });

  it('refuses a token from another workspace, even a real one', async () => {
    const email = `elsewhere-${tag}@redeem.test`;
    const { token } = await invite(email);
    await expect(
      redeemInvitation(db, gotrue, {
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
      redeemInvitation(db, gotrue, {
        workspaceId,
        token,
        name: 'Late',
        email,
        password: PASSWORD,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});
