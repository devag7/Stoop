/**
 * The migration entrypoint, proved against a real Postgres.
 *
 * Everything here is about state a fake cannot hold: which ledger a database's
 * history is written in, and what a second process does while a first one is
 * migrating. `5ab8315` changed the first of those and shipped, because nothing
 * ran a migration against a database that had already been migrated by the code
 * it replaced — which is every existing install.
 *
 * ## How to run it
 *
 * ```sh
 * docker run -d --name migratetest \
 *   -e POSTGRES_PASSWORD=t -e POSTGRES_USER=stoop -e POSTGRES_DB=stoop \
 *   -p 55433:5432 pgvector/pgvector:pg17
 *
 * TEST_DATABASE_URL="postgres://stoop:t@localhost:55433/stoop" \
 *   node_modules/.bin/vitest run
 * ```
 *
 * With no database reachable the suite SKIPS with a message saying so, for the
 * same reason `rls.test.ts` does: a green run that could not connect is a false
 * all-clear on the control the test was written to guard.
 *
 * Each test gets its own throwaway database, because the thing under test is
 * what a migration run does to a database's whole prior state.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runMigrations } from './migrate.js';

// A direct connection when one is given: this file runs the migrator, which
// holds a session-level lock that a transaction pooler cannot keep.
const ADMIN_URL =
  process.env.TEST_MIGRATION_DATABASE_URL ??
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL;

/** Long enough for six migrations against a cold container, twice over. */
const TIMEOUT = 120_000;

// `fileURLToPath`, not `new URL(...).pathname`: the latter percent-encodes a
// space or a non-ASCII character in the checkout path and the folder is then
// not found. Same reason as the note in migrate.ts.
const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../drizzle');

/**
 * How many migrations there are, read from the journal rather than written down.
 *
 * A literal here would have to be edited by whoever adds a migration, and the
 * failure when they forget reads as "the adoption is broken" rather than "the
 * test is stale".
 */
const MIGRATION_COUNT: number = (
  JSON.parse(readFileSync(resolve(MIGRATIONS_DIR, 'meta/_journal.json'), 'utf8')) as {
    entries: unknown[];
  }
).entries.length;

async function probe(url: string | undefined): Promise<string | null> {
  if (!url) {
    return 'neither TEST_DATABASE_URL nor DATABASE_URL is set';
  }

  const client = postgres(url, { max: 1, connect_timeout: 5, onnotice: () => {} });
  try {
    await client`select 1`;
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    await client.end({ timeout: 5 });
  }
}

const unreachable = await probe(ADMIN_URL);

if (unreachable) {
  console.warn(
    [
      '',
      'SKIPPED: packages/db/src/migrate.test.ts needs a real Postgres.',
      `  reason: ${unreachable}`,
      '',
      '  docker run -d --name migratetest -e POSTGRES_PASSWORD=t \\',
      '    -e POSTGRES_USER=stoop -e POSTGRES_DB=stoop \\',
      '    -p 55433:5432 pgvector/pgvector:pg17',
      '  export TEST_DATABASE_URL=postgres://stoop:t@localhost:55433/stoop',
      '',
      '  Upgrading an existing install was NOT verified by this run.',
      '',
    ].join('\n'),
  );
}

/**
 * Migrate the way this repository did before `5ab8315`: the ORM migrator with
 * no ledger configured, which drizzle defaults to `drizzle.__drizzle_migrations`.
 *
 * Deliberately calls drizzle directly rather than an old copy of
 * `runMigrations`. What is being reproduced is the *database state* a previous
 * release left behind, and that state is defined by drizzle's defaults, not by
 * any code of ours that no longer exists.
 */
async function migrateTheOldWay(url: string): Promise<void> {
  const client = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_DIR });
  } finally {
    await client.end({ timeout: 5 });
  }
}

interface LedgerState {
  legacy: number | null;
  adopted: number | null;
  tables: number;
}

/** `null` where the ledger table does not exist at all. */
async function inspect(url: string): Promise<LedgerState> {
  const client = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const count = async (schema: string): Promise<number | null> => {
      const [present] = await client`
        select to_regclass(${`${schema}.__drizzle_migrations`}) is not null as ok
      `;
      if (!present?.ok) return null;
      const [row] = await client`
        select count(*)::int as n from ${client(schema)}.${client('__drizzle_migrations')}
      `;
      return row?.n ?? 0;
    };

    const [tables] = await client`
      select count(*)::int as n
        from pg_tables
       where schemaname = 'public' and tablename <> '__drizzle_migrations'
    `;

    return {
      legacy: await count('drizzle'),
      adopted: await count('public'),
      tables: tables?.n ?? 0,
    };
  } finally {
    await client.end({ timeout: 5 });
  }
}

describe.skipIf(unreachable !== null)('runMigrations', () => {
  // biome-ignore lint/style/noNonNullAssertion: describe.skipIf guarantees this ran only when set.
  const adminUrl = ADMIN_URL!;
  const created: string[] = [];

  /** A database of its own, dropped in `afterAll`. */
  async function freshDatabase(): Promise<string> {
    const name = `sw_migrate_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
    try {
      // CREATE DATABASE cannot run inside a transaction block, and the
      // identifier is generated here rather than supplied, so `unsafe` is safe.
      await admin.unsafe(`create database "${name}"`);
    } finally {
      await admin.end({ timeout: 5 });
    }
    created.push(name);

    const url = new URL(adminUrl);
    url.pathname = `/${name}`;
    return url.toString();
  }

  beforeAll(async () => {
    // Nothing to prepare; the guard exists so a connection failure surfaces
    // here rather than inside the first assertion.
    const failure = await probe(adminUrl);
    expect(failure).toBeNull();
  }, TIMEOUT);

  afterAll(async () => {
    if (created.length === 0) return;
    const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
    try {
      for (const name of created) {
        await admin.unsafe(`drop database if exists "${name}" with (force)`);
      }
    } finally {
      await admin.end({ timeout: 5 });
    }
  }, TIMEOUT);

  it(
    'migrates a database that has never been migrated',
    async () => {
      const url = await freshDatabase();

      await runMigrations(url);

      const state = await inspect(url);
      expect(state.adopted).toBe(MIGRATION_COUNT);
      expect(state.tables).toBeGreaterThan(25);
      // Nothing wrote the legacy ledger, so nothing should have created it.
      expect(state.legacy).toBeNull();
    },
    TIMEOUT,
  );

  it(
    'upgrades a database whose history is in the pre-5ab8315 ledger',
    async () => {
      const url = await freshDatabase();

      // The state an existing self-host install is in: fully migrated by a
      // release whose entrypoint used drizzle's default ledger.
      await migrateTheOldWay(url);
      const before = await inspect(url);
      expect(before.legacy).toBe(MIGRATION_COUNT);
      expect(before.adopted).toBeNull();
      expect(before.tables).toBeGreaterThan(25);

      // `docker compose pull && up` on that database. Before the adoption step
      // this threw `type "actor_type" already exists` and the server never
      // started.
      await expect(runMigrations(url)).resolves.toEqual({ authHooks: false });

      const after = await inspect(url);
      expect(after.adopted).toBe(MIGRATION_COUNT);
      expect(after.legacy).toBe(MIGRATION_COUNT);
      // Adopted, not replayed: the schema is the one that was already there.
      expect(after.tables).toBe(before.tables);
    },
    TIMEOUT,
  );

  it(
    'adopts once, however many times it runs',
    async () => {
      const url = await freshDatabase();
      await migrateTheOldWay(url);

      await runMigrations(url);
      await runMigrations(url);
      await runMigrations(url);

      const state = await inspect(url);
      // One set, not three. The dedupe is on `(hash, created_at)`, and a naive
      // `=` comparison would copy a NULL `created_at` on every boot.
      expect(state.adopted).toBe(MIGRATION_COUNT);
    },
    TIMEOUT,
  );

  it(
    'lets only one of several concurrent runs migrate',
    async () => {
      const url = await freshDatabase();

      // Two replicas starting at once — the case the file header used to claim
      // drizzle handled. It does not: drizzle-orm 0.44.7 takes no advisory lock
      // and reads the ledger outside the transaction it writes in, so both
      // processes saw an unmigrated database and both replayed.
      const outcomes = await Promise.allSettled([
        runMigrations(url),
        runMigrations(url),
        runMigrations(url),
      ]);

      const failures = outcomes
        .filter((o): o is PromiseRejectedResult => o.status === 'rejected')
        .map((o) => (o.reason instanceof Error ? o.reason.message : String(o.reason)));

      expect(failures).toEqual([]);

      const state = await inspect(url);
      expect(state.adopted).toBe(MIGRATION_COUNT);
      expect(state.tables).toBeGreaterThan(25);
    },
    TIMEOUT,
  );
});
