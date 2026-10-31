/**
 * The shared rate limiter against real Postgres (migration
 * `0007_shared_rate_limits`).
 *
 * What a fake cannot show: that concurrent callers on many instances see one
 * count, that a window ends, and that the app's own database role can count
 * but cannot read or rewrite the counters.
 *
 * SKIPS loudly with no database. It does not pass.
 */

import { randomUUID } from 'node:crypto';

import { type Database, closeDb, createDb } from '@stoop/db';
import { runMigrations } from '@stoop/db/migrate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  attemptLimiterFrom,
  createPostgresRateLimiter,
  createTieredRateLimiter,
} from './postgres-rate-limit.js';

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const APP_ROLE = 'stoop_rl_test';
const APP_PASSWORD = 'rate-limit-test-only';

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

const unreachable = await probe(DATABASE_URL);
if (unreachable) {
  console.warn(
    [
      '',
      'SKIPPED: packages/server-core/src/postgres-rate-limit.integration.test.ts needs a real Postgres.',
      `  reason: ${unreachable}`,
      '',
      '  The shared rate limiter was NOT checked.',
      '',
    ].join('\n'),
  );
}

describe.skipIf(unreachable !== null)('rate limits shared through Postgres', () => {
  // biome-ignore lint/style/noNonNullAssertion: describe.skipIf guarantees this ran only when set.
  const adminUrl = DATABASE_URL!;
  let admin: Database;
  let asAppRole: Database;
  const prefix = `test-${randomUUID().slice(0, 8)}`;

  beforeAll(async () => {
    await runMigrations(process.env.TEST_MIGRATION_DATABASE_URL ?? adminUrl);
    admin = createDb(adminUrl);
    await admin.execute(`drop role if exists ${APP_ROLE}`);
    await admin.execute(
      `create role ${APP_ROLE} login password '${APP_PASSWORD}' nobypassrls in role stoop_app`,
    );
    const url = new URL(adminUrl);
    url.username = APP_ROLE;
    url.password = APP_PASSWORD;
    asAppRole = createDb(url.toString(), { max: 25 });
  }, 60_000);

  afterAll(async () => {
    if (asAppRole) await closeDb(asAppRole);
    if (!admin) return;
    await admin.execute(`delete from public.stoop_rate_limits where key like '${prefix}%'`);
    await admin.execute(`drop role if exists ${APP_ROLE}`);
    await closeDb(admin);
  }, 60_000);

  it('allows exactly the limit when twenty instances ask at once', async () => {
    const limiter = createPostgresRateLimiter(asAppRole);
    const verdicts = await Promise.all(
      Array.from({ length: 20 }, () => limiter.check(`${prefix}:burst`, 10, 60)),
    );
    expect(verdicts.filter((verdict) => verdict.allowed)).toHaveLength(10);
    for (const refused of verdicts.filter((verdict) => !verdict.allowed)) {
      expect(refused.retryAfter).toBeGreaterThanOrEqual(1);
      expect(refused.retryAfter).toBeLessThanOrEqual(60);
    }
  });

  it('never tells a caller to wait longer than the window', async () => {
    // The race the burst above hits now and then, made certain: a caller whose
    // transaction began before another caller opened the window (its now() is
    // earlier than the window's start) once heard 61 s in a 60 s window.
    const key = `${prefix}:early`;
    await admin.execute(`select * from public.stoop_rate_limit_hit('${key}', 1, 60, now())`);
    const [row] = await admin.execute<{ allowed: boolean; retry_after: number }>(
      `select * from public.stoop_rate_limit_hit('${key}', 1, 60, now() - interval '5 seconds')`,
    );
    expect(row?.allowed).toBe(false);
    expect(row?.retry_after).toBe(60);
  });

  it('starts counting again once the window has passed', async () => {
    const limiter = createPostgresRateLimiter(asAppRole);
    expect((await limiter.check(`${prefix}:window`, 1, 1)).allowed).toBe(true);
    expect((await limiter.check(`${prefix}:window`, 1, 1)).allowed).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect((await limiter.check(`${prefix}:window`, 1, 1)).allowed).toBe(true);
  });

  it('keeps separate callers separate', async () => {
    const limiter = createPostgresRateLimiter(asAppRole);
    expect((await limiter.check(`${prefix}:a`, 1, 60)).allowed).toBe(true);
    expect((await limiter.check(`${prefix}:b`, 1, 60)).allowed).toBe(true);
  });

  it('lets the app role count, and nothing more', async () => {
    // RLS with no policy and no table grants: the definer function is the only
    // way in, so a compromised app connection cannot reset anyone's budget.
    await expect(asAppRole.execute('select * from public.stoop_rate_limits')).rejects.toThrow();
    await expect(asAppRole.execute('delete from public.stoop_rate_limits')).rejects.toThrow();
  });

  it('counts credential guesses under auth:, so a tiered limiter shares them', async () => {
    const keys: string[] = [];
    const shared = createPostgresRateLimiter(asAppRole);
    const recording = {
      check: (key: string, limit: number, windowSeconds: number) => {
        keys.push(key);
        return shared.check(key, limit, windowSeconds);
      },
    };
    const attempts = attemptLimiterFrom(recording, 2);
    expect((await attempts.check(`${prefix}:redeem`)).allowed).toBe(true);
    expect((await attempts.check(`${prefix}:redeem`)).allowed).toBe(true);
    expect((await attempts.check(`${prefix}:redeem`)).allowed).toBe(false);
    expect(keys.every((key) => key.startsWith('auth:'))).toBe(true);
    await admin.execute(`delete from public.stoop_rate_limits where key like 'auth:${prefix}%'`);
  });
});

describe('when Postgres does not answer', () => {
  it('lets the call through rather than taking the app down', async () => {
    const broken = {
      execute: async () => {
        throw new Error('connection refused');
      },
    } as unknown as Database;
    expect(await createPostgresRateLimiter(broken).check('ai:x', 1, 60)).toEqual({
      allowed: true,
      retryAfter: 0,
    });
  });
});

describe('the tiered limiter', () => {
  it('keeps the general budget local and sends money and guessing to the shared store', async () => {
    const seen: Array<[string, string]> = [];
    const named = (name: string) => ({
      check: async (key: string) => {
        seen.push([name, key]);
        return { allowed: true, retryAfter: 0 };
      },
    });
    const tiered = createTieredRateLimiter({ local: named('local'), shared: named('shared') });
    for (const key of ['api:u', 'ai:u', 'auth:invitation_redeem:1.2.3.4', 'import:u']) {
      await tiered.check(key, 1, 60);
    }
    expect(seen).toEqual([
      ['local', 'api:u'],
      ['shared', 'ai:u'],
      ['shared', 'auth:invitation_redeem:1.2.3.4'],
      ['shared', 'import:u'],
    ]);
  });
});
