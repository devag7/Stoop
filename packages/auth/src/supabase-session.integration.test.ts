/**
 * A real GoTrue sign-in, resolved by `resolveActor` as the app's database role.
 *
 * The unit tests in `supabase.test.ts` sign their own tokens. This one gets its
 * tokens the way a browser does, from GoTrue's password grant, and puts them in
 * the cookie `@supabase/ssr` writes, so a disagreement between GoTrue's claims
 * and the verifier (the issuer GoTrue omits unless told, a claim it renames)
 * fails here rather than at somebody's first sign-in.
 *
 * Needs the same setup as `packages/db/src/auth-profile.integration.test.ts`,
 * with GoTrue started with GOTRUE_JWT_ISSUER=http://localhost:3000/auth/v1.
 * SKIPS loudly without it. It does not pass.
 */

import { randomUUID } from 'node:crypto';

import {
  type Database,
  type GoTrueAdmin,
  closeDb,
  createDb,
  createGoTrueAdmin,
  serviceRoleToken,
} from '@stoop/db';
import { runMigrations } from '@stoop/db/migrate';
import { stringToBase64URL } from '@supabase/ssr';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { resolveActor, resolveTicketPrincipal } from './session.js';
import { STOOP_AUTH_COOKIE, createSupabaseVerifier, supabaseCookieReader } from './supabase.js';

const ADMIN_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const GOTRUE_URL = process.env.TEST_GOTRUE_URL;
const JWT_SECRET = process.env.TEST_GOTRUE_JWT_SECRET;
/** What GOTRUE_JWT_ISSUER is set to, minus `/auth/v1`. */
const APP_URL = 'http://localhost:3000';

const APP_ROLE = 'stoop_supabase_session_test';
const APP_PASSWORD = 'supabase-session-test-only';
const PASSWORD = 'a-long-enough-password';

async function probe(): Promise<string | null> {
  if (!ADMIN_URL) return 'neither TEST_DATABASE_URL nor DATABASE_URL is set';
  if (!GOTRUE_URL) return 'TEST_GOTRUE_URL is not set';
  if (!JWT_SECRET) return 'TEST_GOTRUE_JWT_SECRET is not set';
  try {
    const health = await fetch(`${GOTRUE_URL}/health`);
    return health.ok ? null : `GoTrue answered ${health.status} on /health`;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

const unreachable = await probe();

if (unreachable) {
  console.warn(
    [
      '',
      'SKIPPED: packages/auth/src/supabase-session.integration.test.ts needs Postgres and a real GoTrue.',
      `  reason: ${unreachable}`,
      '',
      '  Signing in with a Supabase session was NOT verified.',
      '',
    ].join('\n'),
  );
}

describe.skipIf(unreachable !== null)('a Supabase sign-in, end to end', () => {
  // biome-ignore lint/style/noNonNullAssertion: describe.skipIf guarantees these are set.
  const adminUrl = ADMIN_URL!;
  // biome-ignore lint/style/noNonNullAssertion: as above.
  const gotrueUrl = GOTRUE_URL!;
  // biome-ignore lint/style/noNonNullAssertion: as above.
  const secret = JWT_SECRET!;

  let admin: Database;
  let asApp: Database;
  let gotrue: GoTrueAdmin;
  const created: string[] = [];
  const suffix = randomUUID().slice(0, 8);

  const supabase = () =>
    supabaseCookieReader(createSupabaseVerifier({ supabaseUrl: APP_URL, jwtSecret: secret }));

  /** The cookie `@supabase/ssr` writes, under Stoop's fixed name. */
  const cookieFor = (session: object) =>
    `${STOOP_AUTH_COOKIE}=base64-${stringToBase64URL(JSON.stringify(session))}`;

  async function signIn(local: string) {
    const email = `${local}-${suffix}@example.test`;
    const user = await gotrue.createUser({ email, password: PASSWORD, emailConfirm: true });
    created.push(user.id);
    const response = await fetch(`${gotrueUrl}/token?grant_type=password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(response.status).toBe(200);
    const session = (await response.json()) as { access_token: string };
    return { user, email, session, cookie: cookieFor(session) };
  }

  /** GoTrue's `session_id`, read out of the access token inside a cookie. */
  const sessionIdOf = (cookie: string): string => {
    const json = Buffer.from(cookie.split('=base64-')[1] ?? '', 'base64url').toString();
    const token = (JSON.parse(json) as { access_token: string }).access_token;
    const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString());
    return payload.session_id as string;
  };

  const resolve = (cookie: string | null, requireLiveSession = false) =>
    resolveActor(new Request('http://localhost/', { headers: cookie ? { cookie } : {} }), {
      db: asApp,
      supabase: supabase(),
      requireLiveSession,
    });

  beforeAll(async () => {
    const migrated = await runMigrations(process.env.TEST_MIGRATION_DATABASE_URL ?? adminUrl);
    expect(migrated.authHooks).toBe(true);
    admin = createDb(adminUrl);
    gotrue = createGoTrueAdmin({ url: gotrueUrl, token: () => serviceRoleToken(secret) });
    await admin.execute(`drop role if exists ${APP_ROLE}`);
    await admin.execute(
      `create role ${APP_ROLE} login password '${APP_PASSWORD}' nobypassrls in role stoop_app`,
    );
    const url = new URL(adminUrl);
    url.username = APP_ROLE;
    url.password = APP_PASSWORD;
    asApp = createDb(url.toString());
  });

  afterAll(async () => {
    for (const id of created) await gotrue.deleteUser(id).catch(() => {});
    if (created.length > 0) {
      await admin.execute(
        `delete from users where id in (${created.map((id) => `'${id}'`).join(',')})`,
      );
    }
    if (asApp) await closeDb(asApp);
    if (admin) {
      await admin.execute(`drop role if exists ${APP_ROLE}`);
      await closeDb(admin);
    }
  });

  it('resolves the person behind the cookie, as a human', async () => {
    const { user, email, cookie } = await signIn('ada');
    const resolved = await resolve(cookie);
    expect(resolved.credential).toBe('cookie');
    // The sign-in session rides along, for the edge tickets that name it.
    expect(resolved.session).toEqual({ userId: user.id, email, sessionId: sessionIdOf(cookie) });
    expect(resolved.actor).toEqual({ kind: 'human', userId: user.id });
  });

  it('lets a socket open while the session is signed in, and not after sign-out', async () => {
    const { cookie, session } = await signIn('socket');
    expect((await resolve(cookie, true)).actor).not.toBeNull();

    const signOut = await fetch(`${gotrueUrl}/logout`, {
      method: 'POST',
      headers: { authorization: `Bearer ${session.access_token}` },
    });
    expect(signOut.status).toBe(204);

    expect((await resolve(cookie, true)).actor).toBeNull();
    // An HTTP request still gets through until the token expires: the accepted
    // risk of short-lived tokens checked locally (JWT expiry is an hour).
    expect((await resolve(cookie, false)).actor).not.toBeNull();
  });

  it('vouches for an edge ticket only while its sign-in session lasts', async () => {
    const { user, cookie, session } = await signIn('ticket');
    const sid = sessionIdOf(cookie);

    expect(await resolveTicketPrincipal(asApp, { uid: user.id, sid })).toMatchObject({
      session: { userId: user.id, sessionId: sid },
      actor: { kind: 'human', userId: user.id },
    });
    // Someone else's id with this session: refused.
    expect(await resolveTicketPrincipal(asApp, { uid: randomUUID(), sid })).toBeNull();
    // Not a uuid at all: refused without a query.
    expect(await resolveTicketPrincipal(asApp, { uid: 'nobody', sid })).toBeNull();

    const signOut = await fetch(`${gotrueUrl}/logout`, {
      method: 'POST',
      headers: { authorization: `Bearer ${session.access_token}` },
    });
    expect(signOut.status).toBe(204);
    expect(await resolveTicketPrincipal(asApp, { uid: user.id, sid })).toBeNull();
  });

  it('refuses a valid token whose account has been deleted', async () => {
    const { user, cookie } = await signIn('gone');
    await gotrue.deleteUser(user.id);
    const resolved = await resolve(cookie);
    expect(resolved.actor).toBeNull();
    expect(resolved.credential).toBeNull();
  });

  it('is anonymous with no cookie, a tampered one, or the right session under another name', async () => {
    const { session } = await signIn('tamper');
    expect((await resolve(null)).actor).toBeNull();

    const [head, body] = session.access_token.split('.');
    const forged = `${head}.${body}.${'A'.repeat(43)}`;
    expect((await resolve(cookieFor({ ...session, access_token: forged }))).actor).toBeNull();

    const elsewhere = `sb-localhost-auth-token=base64-${stringToBase64URL(JSON.stringify(session))}`;
    expect((await resolve(elsewhere)).actor).toBeNull();
  });
});
