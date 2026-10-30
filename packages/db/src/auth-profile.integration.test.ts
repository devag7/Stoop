/**
 * Profiles for sign-in accounts, against a real GoTrue (migration 0003).
 *
 * GoTrue writes `auth.users` as its own role, `supabase_auth_admin`, which is
 * neither a superuser nor allowed to execute the trigger function. Whether the
 * triggers still fire for it, and whether the profile they write is right, is
 * only provable with the real server doing the inserting: a test that inserted
 * into `auth.users` by hand, as a superuser, would pass while sign-up broke.
 *
 * Needs Postgres with `infra/postgres/auth-init.sql` applied and GoTrue running
 * against the same database:
 *   TEST_DATABASE_URL     the database (superuser, as the migrations need)
 *   TEST_GOTRUE_URL       GoTrue's own address, e.g. http://127.0.0.1:59999
 *   TEST_GOTRUE_JWT_SECRET  the GOTRUE_JWT_SECRET it was started with
 *
 * SKIPS loudly when any of them is missing or unreachable. It does not pass.
 */

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type Database, closeDb, createDb } from './client.js';
import { type GoTrueAdmin, GoTrueError, createGoTrueAdmin, serviceRoleToken } from './gotrue.js';
import { runMigrations } from './migrate.js';

const ADMIN_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const GOTRUE_URL = process.env.TEST_GOTRUE_URL;
const JWT_SECRET = process.env.TEST_GOTRUE_JWT_SECRET;

const APP_ROLE = 'stoop_auth_profile_test';
const APP_PASSWORD = 'auth-profile-test-only';

async function probe(): Promise<string | null> {
  if (!ADMIN_URL) return 'neither TEST_DATABASE_URL nor DATABASE_URL is set';
  if (!GOTRUE_URL) return 'TEST_GOTRUE_URL is not set';
  if (!JWT_SECRET) return 'TEST_GOTRUE_JWT_SECRET is not set';
  let db: Database | undefined;
  try {
    db = createDb(ADMIN_URL);
    const rows = await db.execute<{ present: boolean }>(
      `select to_regclass('auth.users') is not null as present`,
    );
    if (!rows[0]?.present)
      return 'auth.users does not exist (has GoTrue run against this database?)';
    const health = await fetch(`${GOTRUE_URL}/health`);
    if (!health.ok) return `GoTrue answered ${health.status} on /health`;
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    if (db) await closeDb(db);
  }
}

const unreachable = await probe();

if (unreachable) {
  console.warn(
    [
      '',
      'SKIPPED: packages/db/src/auth-profile.integration.test.ts needs Postgres and a real GoTrue.',
      `  reason: ${unreachable}`,
      '',
      '  The sign-in profile triggers were NOT verified.',
      '',
    ].join('\n'),
  );
}

interface Profile {
  id: string;
  name: string;
  email: string;
  email_verified: boolean;
  /** Raw `execute` returns timestamps as text. */
  deleted_at: string | null;
}

describe.skipIf(unreachable !== null)('profiles for sign-in accounts', () => {
  // biome-ignore lint/style/noNonNullAssertion: describe.skipIf guarantees these are set.
  const adminUrl = ADMIN_URL!;
  // biome-ignore lint/style/noNonNullAssertion: as above.
  const gotrueUrl = GOTRUE_URL!;
  // biome-ignore lint/style/noNonNullAssertion: as above.
  const secret = JWT_SECRET!;

  let db: Database;
  let asApp: Database;
  let gotrue: GoTrueAdmin;
  const created: string[] = [];
  const suffix = randomUUID().slice(0, 8);
  const address = (local: string) => `${local}-${suffix}@example.test`;

  const profile = async (id: string): Promise<Profile | undefined> => {
    const rows = await db.execute<Profile>(
      `select id, name, email, email_verified, deleted_at from users where id = '${id}'`,
    );
    return rows[0];
  };

  const createAccount = async (input: Parameters<GoTrueAdmin['createUser']>[0]) => {
    const user = await gotrue.createUser(input);
    created.push(user.id);
    return user;
  };

  beforeAll(async () => {
    const result = await runMigrations(process.env.TEST_MIGRATION_DATABASE_URL ?? adminUrl);
    expect(result.authHooks).toBe(true);
    db = createDb(adminUrl);
    gotrue = createGoTrueAdmin({ url: gotrueUrl, token: () => serviceRoleToken(secret) });

    await db.execute(`drop role if exists ${APP_ROLE}`);
    await db.execute(
      `create role ${APP_ROLE} login password '${APP_PASSWORD}' nobypassrls in role stoop_app`,
    );
    const url = new URL(adminUrl);
    url.username = APP_ROLE;
    url.password = APP_PASSWORD;
    asApp = createDb(url.toString());
  });

  afterAll(async () => {
    for (const id of created) {
      await gotrue.deleteUser(id).catch(() => {});
    }
    if (created.length > 0) {
      await db.execute(
        `delete from users where id in (${created.map((id) => `'${id}'`).join(',')})`,
      );
    }
    if (asApp) await closeDb(asApp);
    if (db) {
      await db.execute(`drop role if exists ${APP_ROLE}`);
      await closeDb(db);
    }
  });

  it('runs GoTrue as a role that is not a superuser, so the rest of this file means something', async () => {
    const rows = await db.execute<{ rolsuper: boolean; can_execute: boolean }>(
      `select r.rolsuper,
              has_function_privilege(r.oid, 'public.stoop_sync_auth_user()', 'execute') as can_execute
         from pg_roles r where r.rolname = 'supabase_auth_admin'`,
    );
    expect(rows[0]).toEqual({ rolsuper: false, can_execute: false });
  });

  it('gives a new account a profile with its name, address and confirmation', async () => {
    const user = await createAccount({
      email: address('Ada.Lovelace').toUpperCase(),
      password: 'a-long-enough-password',
      emailConfirm: true,
      name: '  Ada Lovelace  ',
    });

    expect(await profile(user.id)).toMatchObject({
      id: user.id,
      name: 'Ada Lovelace',
      email: address('ada.lovelace'),
      email_verified: true,
      deleted_at: null,
    });
  });

  it('names an account with no name after its address, and leaves it unconfirmed', async () => {
    const user = await createAccount({ email: address('grace') });
    expect(await profile(user.id)).toMatchObject({
      name: `grace-${suffix}`,
      email_verified: false,
    });
  });

  it('copies a changed or confirmed address across, and leaves the name alone', async () => {
    const user = await createAccount({ email: address('before'), name: 'Before' });
    await db.execute(`update users set name = 'Renamed in Stoop' where id = '${user.id}'`);

    await gotrue.updateUser(user.id, {
      email: address('after'),
      emailConfirm: true,
      name: 'Metadata edit',
    });

    expect(await profile(user.id)).toMatchObject({
      name: 'Renamed in Stoop',
      email: address('after'),
      email_verified: true,
    });
  });

  it('keeps the profile of a deleted account for its messages, and frees the address', async () => {
    const reused = address('leaver');
    const user = await createAccount({ email: reused, emailConfirm: true });
    await gotrue.deleteUser(user.id);

    const left = await profile(user.id);
    expect(left?.deleted_at).not.toBeNull();
    expect(left?.email).toBe(`${user.id}@deleted.invalid`);

    // The same person can sign up again, as a new account.
    const again = await createAccount({ email: reused, emailConfirm: true });
    expect(again.id).not.toBe(user.id);
    expect((await profile(again.id))?.email).toBe(reused);
  });

  it('refuses an account whose address already belongs to another profile', async () => {
    const taken = address('taken');
    const squatter = randomUUID();
    created.push(squatter);
    await db.execute(
      `insert into users (id, name, email) values ('${squatter}', 'Existing', '${taken}')`,
    );

    const attempt = gotrue.createUser({ email: taken, emailConfirm: true });
    await expect(attempt).rejects.toBeInstanceOf(GoTrueError);

    // Nothing half-made: no account was left behind without a profile.
    const accounts = await db.execute<{ n: number }>(
      `select count(*)::int as n from auth.users where email = '${taken}'`,
    );
    expect(accounts[0]?.n).toBe(0);
  });

  it('knows whether a sign-in session is live, and stops knowing it at sign-out', async () => {
    const email = address('session');
    const password = 'a-long-enough-password';
    const user = await createAccount({ email, password, emailConfirm: true });

    const signIn = await fetch(`${gotrueUrl}/token?grant_type=password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    expect(signIn.status).toBe(200);
    const { access_token: token } = (await signIn.json()) as { access_token: string };
    const claims = JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as { session_id: string };

    const alive = async (sessionId: string, userId: string) => {
      const rows = await asApp.execute<{ alive: boolean }>(
        `select public.stoop_auth_session_alive('${sessionId}', '${userId}') as alive`,
      );
      return rows[0]?.alive;
    };

    expect(await alive(claims.session_id, user.id)).toBe(true);
    // Someone else's session is not yours.
    expect(await alive(claims.session_id, randomUUID())).toBe(false);

    const signOut = await fetch(`${gotrueUrl}/logout`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(signOut.status).toBe(204);
    expect(await alive(claims.session_id, user.id)).toBe(false);
  });

  it('takes a new password set by the command in SETUP.md, for an install with no email', async () => {
    // "I forgot my password" without email: the operator runs this in the
    // postgres container. GoTrue must accept the hash pgcrypto makes.
    const email = address('forgot');
    await createAccount({ email, password: 'the-old-long-password', emailConfirm: true });
    await db.execute(
      `update auth.users set encrypted_password = crypt('the-new-long-password', gen_salt('bf', 10)) where email = '${email}'`,
    );

    const grant = (password: string) =>
      fetch(`${gotrueUrl}/token?grant_type=password`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password }),
      }).then((response) => response.status);
    expect(await grant('the-new-long-password')).toBe(200);
    expect(await grant('the-old-long-password')).toBe(400);
  });

  it('lets the app ask its two questions, and nothing else', async () => {
    const humans = await asApp.execute<{ yes: boolean }>(
      'select public.stoop_has_human_users() as yes',
    );
    expect(humans[0]?.yes).toBe(true);

    const install = await asApp.execute('select public.stoop_install_auth_hooks()').then(
      () => null,
      (error: unknown) => error,
    );
    // drizzle wraps the driver's error; the reason is on `cause`.
    expect(String((install as { cause?: unknown } | null)?.cause)).toMatch(/permission denied/);
    const direct = await db.execute<{ can: boolean }>(
      `select has_function_privilege('${APP_ROLE}', 'public.stoop_sync_auth_user()', 'execute') as can`,
    );
    expect(direct[0]?.can).toBe(false);
  });

  it('gives a profile to an account that has none, as after the wrong boot order', async () => {
    // GoTrue took a sign-up before the app had migrated, so no trigger made
    // a profile. Imitated by removing this one account's profile, not by
    // dropping the trigger: every package's tests share this database and
    // run at once, and a dropped trigger (or one re-bound mid-test by another
    // package's migrations) broke whichever test was signing up at that
    // moment. Found Oct 30, when two full runs failed in two different places.
    const user = await createAccount({ email: address('early'), name: 'Early Bird' });
    await db.execute(`delete from users where id = '${user.id}'`);
    expect(await profile(user.id)).toBeUndefined();

    await runMigrations(process.env.TEST_MIGRATION_DATABASE_URL ?? adminUrl);
    expect(await profile(user.id)).toMatchObject({ name: 'Early Bird', email: address('early') });
  });

  it('binds exactly three triggers however often the migrations run', async () => {
    await runMigrations(process.env.TEST_MIGRATION_DATABASE_URL ?? adminUrl);
    await runMigrations(process.env.TEST_MIGRATION_DATABASE_URL ?? adminUrl);
    const rows = await db.execute<{ tgname: string }>(
      `select tgname from pg_trigger
        where tgrelid = 'auth.users'::regclass and tgname like 'stoop_auth_user_%'
        order by tgname`,
    );
    expect(rows.map((row) => row.tgname)).toEqual([
      'stoop_auth_user_created',
      'stoop_auth_user_deleted',
      'stoop_auth_user_updated',
    ]);
  });
});
