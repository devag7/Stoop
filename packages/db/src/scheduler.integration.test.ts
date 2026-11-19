/**
 * Claiming due agents, as the app role, under row-level security.
 *
 * The scheduler asks a question no tenant can ask: which agents, across every
 * workspace, are due. `agents` carries `workspace_id` and therefore the FORCE'd
 * isolation policy, so an unscoped read returns nothing — the same shape as the
 * API token lookup that was silently broken until Phase 4. This connects as a
 * role the policy applies to, which is the only configuration where that is
 * visible.
 *
 * It also checks the property the scheduler's correctness rests on: two
 * instances claiming at once take each agent exactly once.
 *
 * SKIPS loudly with no database. It does not pass.
 */

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type Database, closeDb, createDb } from './client.js';
import { runMigrations } from './migrate.js';

const ADMIN_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

const APP_ROLE = 'stoop_sched_test';
const APP_PASSWORD = 'sched-test-only';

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
      'SKIPPED: packages/db/src/scheduler.integration.test.ts needs a real Postgres.',
      `  reason: ${unreachable}`,
      '',
      '  Claiming scheduled agents was NOT verified against row-level security.',
      '',
    ].join('\n'),
  );
}

describe.skipIf(unreachable !== null)('stoop_claim_due_agents', () => {
  // biome-ignore lint/style/noNonNullAssertion: describe.skipIf guarantees this ran only when set.
  const adminUrl = ADMIN_URL!;
  let admin: Database;
  let asAppRole: Database;

  const suffix = randomUUID().slice(0, 8);
  const organizationId = randomUUID();
  const userId = randomUUID();
  // Two workspaces, because the whole point is that one query spans them.
  const workspaceA = randomUUID();
  const workspaceB = randomUUID();

  async function makeAgent(workspaceId: string, name: string, dueAt: Date | null): Promise<string> {
    const id = randomUUID();
    await admin.execute(
      `insert into agents (id, workspace_id, name, cron_expression, prompt, run_as_user_id, next_run_at)
       values ('${id}', '${workspaceId}', '${name}', '0 9 * * 1', 'do the thing', '${userId}',
               ${dueAt ? `'${dueAt.toISOString()}'` : 'null'})`,
    );
    return id;
  }

  function claim(db: Database, at: Date, limit = 10) {
    return db.execute<{ id: string }>(
      `select id from public.stoop_claim_due_agents('${at.toISOString()}'::timestamptz, interval '15 minutes', ${limit})`,
    );
  }

  beforeAll(async () => {
    // Its own migration run rather than relying on another file's: on a fresh
    // database the files run in parallel, and this one used to reach the
    // tables before `rls.test.ts` had created them. The runner takes an
    // advisory lock, so concurrent runs are safe.
    await runMigrations(process.env.TEST_MIGRATION_DATABASE_URL ?? adminUrl);
    admin = createDb(adminUrl);
    await admin.execute(`drop role if exists ${APP_ROLE}`);
    await admin.execute(
      `create role ${APP_ROLE} login password '${APP_PASSWORD}' nobypassrls in role stoop_app`,
    );

    await admin.execute(
      `insert into organizations (id, name, slug) values ('${organizationId}', 'T', 't-${suffix}')`,
    );
    await admin.execute(
      `insert into users (id, name, email) values ('${userId}', 'Ada', 'ada-${suffix}@example.com')`,
    );
    for (const [id, slug] of [
      [workspaceA, `a-${suffix}`],
      [workspaceB, `b-${suffix}`],
    ]) {
      await admin.execute(
        `insert into workspaces (id, organization_id, name, slug) values ('${id}', '${organizationId}', 'W', '${slug}')`,
      );
    }

    const url = new URL(adminUrl);
    url.username = APP_ROLE;
    url.password = APP_PASSWORD;
    asAppRole = createDb(url.toString());
  }, 60_000);

  afterAll(async () => {
    if (asAppRole) await closeDb(asAppRole);
    if (!admin) return;
    await admin.execute(`delete from organizations where id = '${organizationId}'`);
    await admin.execute(`delete from users where id = '${userId}'`);
    await admin.execute(`drop role if exists ${APP_ROLE}`);
    await closeDb(admin);
  }, 60_000);

  it('is genuinely subject to the policy it is being tested against', async () => {
    const [role] = await asAppRole.execute<{ rolsuper: boolean; rolbypassrls: boolean }>(
      'select rolsuper, rolbypassrls from pg_roles where rolname = current_user',
    );
    expect(role?.rolsuper).toBe(false);
    expect(role?.rolbypassrls).toBe(false);
  });

  it('cannot read agents directly with no workspace scope set', async () => {
    // The condition the function exists for. If this ever returns a row, the
    // policy has gone and the function is no longer the only way in.
    await makeAgent(workspaceA, `direct-${suffix}`, new Date());
    const rows = await asAppRole.execute('select id from agents');
    expect(rows).toHaveLength(0);
  });

  it('claims across every workspace at once, which no tenant could', async () => {
    const at = new Date();
    const a = await makeAgent(workspaceA, `cross-a-${suffix}`, new Date(at.getTime() - 1000));
    const b = await makeAgent(workspaceB, `cross-b-${suffix}`, new Date(at.getTime() - 1000));

    const claimed = await claim(asAppRole, at);
    const ids = claimed.map((row) => row.id);

    expect(ids).toContain(a);
    expect(ids).toContain(b);
  });

  it('does not claim one that is not due yet', async () => {
    const at = new Date();
    const later = await makeAgent(
      workspaceA,
      `later-${suffix}`,
      new Date(at.getTime() + 3_600_000),
    );

    const claimed = await claim(asAppRole, at);
    expect(claimed.map((row) => row.id)).not.toContain(later);
  });

  it('does not claim a disabled or deleted one', async () => {
    const at = new Date();
    const off = await makeAgent(workspaceA, `off-${suffix}`, new Date(at.getTime() - 1000));
    const gone = await makeAgent(workspaceA, `gone-${suffix}`, new Date(at.getTime() - 1000));
    await admin.execute(`update agents set is_enabled = false where id = '${off}'`);
    await admin.execute(`update agents set deleted_at = now() where id = '${gone}'`);

    const claimed = await claim(asAppRole, at);
    const ids = claimed.map((row) => row.id);
    expect(ids).not.toContain(off);
    expect(ids).not.toContain(gone);
  });

  it('pushes the claim out by a lease, so a crash retries instead of never running', async () => {
    const at = new Date();
    const id = await makeAgent(workspaceA, `lease-${suffix}`, new Date(at.getTime() - 1000));

    await claim(asAppRole, at);

    const [row] = await admin.execute<{ next_run_at: Date; last_run_status: string }>(
      `select next_run_at, last_run_status from agents where id = '${id}'`,
    );
    expect(new Date(row?.next_run_at ?? 0).getTime()).toBeGreaterThan(at.getTime());
    expect(row?.last_run_status).toBe('running');
  });

  it('gives one agent to exactly one of two instances claiming together', async () => {
    // The property the whole design rests on. Two replicas both running the
    // scheduler is the default, and an agent claimed twice would post its
    // summary twice and spend a workspace's model budget twice.
    const at = new Date();
    const id = await makeAgent(workspaceA, `race-${suffix}`, new Date(at.getTime() - 1000));

    const [first, second] = await Promise.all([claim(asAppRole, at), claim(asAppRole, at)]);

    const taken = [...first, ...second].filter((row) => row.id === id);
    expect(taken).toHaveLength(1);
  });

  it('records the outcome and the next occurrence', async () => {
    const at = new Date();
    const id = await makeAgent(workspaceA, `finish-${suffix}`, new Date(at.getTime() - 1000));
    await claim(asAppRole, at);

    const next = new Date(at.getTime() + 86_400_000);
    await asAppRole.execute(
      `select public.stoop_finish_agent_run('${id}'::uuid, '${next.toISOString()}'::timestamptz, 'success'::run_status, null)`,
    );

    const [row] = await admin.execute<{
      next_run_at: Date;
      last_run_status: string;
      run_count: number;
    }>(`select next_run_at, last_run_status, run_count from agents where id = '${id}'`);

    expect(new Date(row?.next_run_at ?? 0).toISOString()).toBe(next.toISOString());
    expect(row?.last_run_status).toBe('success');
    expect(Number(row?.run_count)).toBe(1);
  });
});
