/**
 * The first owner, against a real, brand-new Postgres database.
 *
 * What is real here is what a fake would get wrong: the advisory lock that
 * makes two simultaneous setups produce one owner, and `stoop_has_human_users`
 * deciding whether the link still works, run as the app's own role. GoTrue is
 * stood in for by an admin client that writes the profile the trigger would,
 * because a GoTrue cannot be pointed at a database created mid-test; the
 * fresh-install e2e (`apps/web/e2e/fresh`) runs the whole thing for real.
 *
 * SKIPS loudly with no database. It does not pass.
 */

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import { type Database, type GoTrueAdmin, closeDb, createDb } from '@stoop/db';
import { runMigrations } from '@stoop/db/migrate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createFirstOwner, needsFirstOwner, setupToken, setupTokenMatches } from './setup.js';

// A direct connection when one is given: this file runs the migrator, which
// holds a session-level lock that a transaction pooler cannot keep.
const ADMIN_URL =
  process.env.TEST_MIGRATION_DATABASE_URL ??
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL;
const PASSWORD = 'a-long-enough-password';

describe('the setup token', () => {
  it('is 32 URL-safe characters, fixed for a secret and different for another', () => {
    const token = setupToken('a'.repeat(40));
    expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(setupToken('a'.repeat(40))).toBe(token);
    expect(setupToken('b'.repeat(40))).not.toBe(token);
  });

  it('is the same value install.sh prints', () => {
    // The pipeline in infra/install.sh, run for real when openssl is there.
    const secret = 'devcheck-jwt-secret-0123456789abcdef0123456789';
    let printed: string;
    try {
      printed = execFileSync(
        'sh',
        [
          '-c',
          `printf '%s' 'stoop:first-owner:v1' | openssl dgst -sha256 -hmac "$1" -binary | openssl base64 -A | tr '+/' '-_' | tr -d '=' | cut -c1-32`,
          'sh',
          secret,
        ],
        { encoding: 'utf8' },
      ).trim();
    } catch {
      console.warn("SKIPPED: openssl is not available, so install.sh's token was not compared.");
      return;
    }
    expect(printed).toBe(setupToken(secret));
  });

  it('matches only itself', () => {
    const token = setupToken('a'.repeat(40));
    expect(setupTokenMatches(token, token)).toBe(true);
    expect(setupTokenMatches(`${token.slice(0, 31)}x`, token)).toBe(false);
    expect(setupTokenMatches(token.slice(0, 16), token)).toBe(false);
    expect(setupTokenMatches(undefined, token)).toBe(false);
    expect(setupTokenMatches(42, token)).toBe(false);
  });
});

async function probe(url: string | undefined): Promise<string | null> {
  if (!url) return 'neither TEST_DATABASE_URL nor DATABASE_URL is set';
  const db = createDb(url);
  try {
    await db.execute('select 1');
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    await closeDb(db);
  }
}

/** Statements that cannot run in a transaction, on the server's own connection. */
async function onServer(statements: string[]): Promise<void> {
  // biome-ignore lint/style/noNonNullAssertion: only called when the probe passed.
  const db = createDb(ADMIN_URL!, { max: 1 });
  try {
    for (const statement of statements) await db.execute(statement);
  } finally {
    await closeDb(db);
  }
}

const unreachable = await probe(ADMIN_URL);
if (unreachable) {
  console.warn(
    `\nSKIPPED: packages/auth/src/setup.integration.test.ts needs a real Postgres.\n  reason: ${unreachable}\n\n  Creating the first owner was NOT verified.\n`,
  );
}

describe.skipIf(unreachable !== null)('creating the first owner', () => {
  const name = `stoop_setup_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const role = `${name}_app`;
  let admin: Database;
  let asApp: Database;

  /** Stands in for GoTrue: makes the profile the trigger would, a little later. */
  function standIn(delayMs = 0): GoTrueAdmin & { calls: number } {
    const fake = {
      calls: 0,
      async createUser(input: { email: string; name?: string }) {
        fake.calls += 1;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        const id = randomUUID();
        await admin.execute(
          `insert into users (id, name, email, email_verified)
           values ('${id}', '${input.name ?? 'x'}', '${input.email}', true)`,
        );
        return { id, email: input.email };
      },
      async updateUser(): Promise<never> {
        throw new Error('not used');
      },
      async getUser() {
        return null;
      },
      async deleteUser() {},
    };
    return fake;
  }

  beforeAll(async () => {
    await onServer([`create database "${name}"`]);
    // biome-ignore lint/style/noNonNullAssertion: as above.
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${name}`;
    await runMigrations(url.toString());
    admin = createDb(url.toString());
    await admin.execute(
      `create role ${role} login password 'setup-test-only' nobypassrls in role stoop_app`,
    );
    const appUrl = new URL(url.toString());
    appUrl.username = role;
    appUrl.password = 'setup-test-only';
    asApp = createDb(appUrl.toString());
  }, 60_000);

  afterAll(async () => {
    if (asApp) await closeDb(asApp);
    if (admin) await closeDb(admin);
    await onServer([
      `drop database if exists "${name}" with (force)`,
      `drop role if exists ${role}`,
    ]);
  });

  it('refuses a short password before creating anything', async () => {
    const fake = standIn();
    await expect(
      createFirstOwner(asApp, fake, { name: 'Ada', email: 'ada@example.test', password: 'short' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(fake.calls).toBe(0);
  });

  it('is needed while only bots exist', async () => {
    await admin.execute(
      `insert into users (id, name, email, is_bot) values ('${randomUUID()}', 'Bot', 'bot-${name}@bots.invalid', true)`,
    );
    expect(await needsFirstOwner(asApp)).toBe(true);
  });

  it('makes exactly one owner when two people open the link at once', async () => {
    const fake = standIn(300);
    const results = await Promise.allSettled([
      createFirstOwner(asApp, fake, { name: 'Ada', email: 'ada@example.test', password: PASSWORD }),
      createFirstOwner(asApp, fake, {
        name: 'Grace',
        email: 'grace@example.test',
        password: PASSWORD,
      }),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((r) => r.status === 'rejected');
    expect((refused as PromiseRejectedResult).reason).toMatchObject({
      code: 'CONFLICT',
      details: { reason: 'already_set_up' },
    });
    expect(fake.calls).toBe(1);
    expect(await needsFirstOwner(asApp)).toBe(false);
  });

  it('stays closed once anyone has an account', async () => {
    const fake = standIn();
    await expect(
      createFirstOwner(asApp, fake, {
        name: 'Late',
        email: 'late@example.test',
        password: PASSWORD,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(fake.calls).toBe(0);
  });
});
