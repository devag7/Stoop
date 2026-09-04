/**
 * API token authentication, as the app role, under row-level security.
 *
 * This is the test that was missing. `api_tokens` carries `workspace_id` and
 * therefore a FORCE'd workspace-isolation policy, and `verifyApiToken` runs
 * before any workspace scope exists — identifying the caller is what it is for.
 * A plain select matched nothing, every token was rejected as invalid, and the
 * whole credential path was dead against a real database. Nothing caught it:
 * the unit suite runs against a fake, the policy is correct in isolation, and
 * the one query it breaks is the one that cannot set a scope first.
 *
 * So this connects as a role the policy actually applies to — not the owner,
 * not a superuser — which is the only configuration in which the bug exists.
 *
 * SKIPS loudly with no database. It does not pass.
 */

import { createHash, randomUUID } from 'node:crypto';

import {
  type Database,
  closeDb,
  createDb,
  eq,
  organizations,
  users,
  workspaces,
} from '@sprintwire/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApiToken, verifyApiToken } from './api-tokens.js';

const ADMIN_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

const APP_ROLE = 'sprintwire_token_test';
const APP_PASSWORD = 'token-test-only';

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
    [
      '',
      'SKIPPED: packages/auth/src/api-tokens.integration.test.ts needs a real Postgres.',
      `  reason: ${unreachable}`,
      '',
      '  API token authentication was NOT verified against row-level security.',
      '',
    ].join('\n'),
  );
}

describe.skipIf(unreachable !== null)('verifyApiToken, under row-level security', () => {
  // biome-ignore lint/style/noNonNullAssertion: describe.skipIf guarantees this ran only when set.
  const adminUrl = ADMIN_URL!;
  let admin: Database;
  let asAppRole: Database;

  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  const userId = randomUUID();
  const suffix = randomUUID().slice(0, 8);

  beforeAll(async () => {
    admin = createDb(adminUrl);

    // A throwaway login role that is not the owner, not a superuser, and does
    // not bypass RLS — the same shape `rls.test.ts` uses, and the only
    // configuration in which the policy has any effect at all.
    await admin.execute(`drop role if exists ${APP_ROLE}`);
    await admin.execute(
      `create role ${APP_ROLE} login password '${APP_PASSWORD}' nobypassrls in role sprintwire_app`,
    );

    await admin
      .insert(organizations)
      .values({ id: organizationId, name: 'T', slug: `t-${suffix}` });
    await admin
      .insert(users)
      .values({ id: userId, name: 'Ada', email: `ada-${suffix}@example.com` });
    await admin
      .insert(workspaces)
      .values({ id: workspaceId, organizationId, name: 'Acme', slug: `acme-${suffix}` });

    const url = new URL(adminUrl);
    url.username = APP_ROLE;
    url.password = APP_PASSWORD;
    asAppRole = createDb(url.toString());
  }, 60_000);

  afterAll(async () => {
    if (asAppRole) await closeDb(asAppRole);
    if (!admin) return;
    await admin.delete(organizations).where(eq(organizations.id, organizationId));
    await admin.delete(users).where(eq(users.id, userId));
    await admin.execute(`drop role if exists ${APP_ROLE}`);
    await closeDb(admin);
  }, 60_000);

  it('is genuinely subject to the policy it is being tested against', async () => {
    // Asserted first, so a setup that regressed to "we were the owner all
    // along" fails loudly rather than making every test below vacuous.
    const [role] = await asAppRole.execute<{
      rolsuper: boolean;
      rolbypassrls: boolean;
    }>('select rolsuper, rolbypassrls from pg_roles where rolname = current_user');

    expect(role?.rolsuper).toBe(false);
    expect(role?.rolbypassrls).toBe(false);

    const [table] = await asAppRole.execute<{ forced: boolean }>(
      `select relforcerowsecurity as forced from pg_class where relname = 'api_tokens'`,
    );
    expect(table?.forced).toBe(true);
  });

  it('cannot read the table directly with no workspace scope set', async () => {
    // The condition that made every token invalid. Kept as an assertion rather
    // than a comment: if this ever returns a row, the policy has been dropped
    // and the lookup function is no longer the only way in.
    const created = await createApiToken(admin, {
      workspaceId,
      userId,
      name: 'direct read',
    });

    const rows = await asAppRole.execute(
      `select id from api_tokens where token_hash = '${hashOf(created.token)}'`,
    );
    expect(rows).toHaveLength(0);
  });

  it('resolves a live token anyway, through the lookup function', async () => {
    const created = await createApiToken(admin, { workspaceId, userId, name: 'Claude Desktop' });

    const result = await verifyApiToken(asAppRole, created.token, { ip: '203.0.113.7' });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.reason);
    expect(result.token.workspaceId).toBe(workspaceId);
    expect(result.token.userId).toBe(userId);
  });

  it('records the use, which is the other statement the policy blocked', async () => {
    const created = await createApiToken(admin, { workspaceId, userId, name: 'touch' });

    const before = await verifyApiToken(asAppRole, created.token, { touch: false });
    expect(before.ok && before.token.lastUsedAt).toBeNull();

    await verifyApiToken(asAppRole, created.token, { ip: '203.0.113.7' });

    const after = await verifyApiToken(asAppRole, created.token, { touch: false });
    expect(after.ok && after.token.lastUsedAt).toBeInstanceOf(Date);
  });

  it('still refuses a revoked token', async () => {
    // The lookup runs with the owner's rights, so the checks that used to be
    // behind the policy are now the only thing refusing anything.
    const created = await createApiToken(admin, { workspaceId, userId, name: 'revoked' });
    await admin.execute(
      `update api_tokens set revoked_at = now() where id = '${created.record.id}'`,
    );

    const result = await verifyApiToken(asAppRole, created.token);
    expect(result).toMatchObject({ ok: false, reason: 'revoked' });
  });

  it('still refuses an expired token', async () => {
    // Backdating the expiry is impossible by design — `api_tokens_expiry_ck`
    // refuses an expiry before creation, which is a constraint worth knowing
    // about. So the clock moves instead, which is also closer to what happens.
    const expiresAt = new Date(Date.now() + 60_000);
    const created = await createApiToken(admin, {
      workspaceId,
      userId,
      name: 'expired',
      expiresAt,
    });

    const stillLive = await verifyApiToken(asAppRole, created.token, { touch: false });
    expect(stillLive.ok).toBe(true);

    const later = new Date(expiresAt.getTime() + 1_000);
    const result = await verifyApiToken(asAppRole, created.token, { now: later });
    expect(result).toMatchObject({ ok: false, reason: 'expired' });
  });

  it('refuses a well-formed token nobody minted', async () => {
    const result = await verifyApiToken(asAppRole, 'swk_live_not_a_real_token_at_all');
    expect(result).toMatchObject({ ok: false, reason: 'unknown' });
  });
});

function hashOf(token: string): string {
  // Computed here rather than imported, so the direct-read assertion is not
  // going through the same function whose storage it is checking.
  return createHash('sha256').update(token, 'utf8').digest('hex');
}
