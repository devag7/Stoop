/**
 * Migration entrypoint.
 *
 * The container entrypoint runs this before starting the server, so a fresh
 * install and an upgrade take the same path and neither needs a separate
 * migration job — which would be a fifth container. See docs/PROJECT.md §13.
 *
 *   node packages/db/dist/migrate.js
 *
 * Safe to run concurrently, because of the advisory lock taken below. It is
 * taken here rather than relied upon from the library: drizzle-orm 0.44.7 takes
 * no lock of any kind, and reads the ledger *outside* the transaction it then
 * writes in (`pg-core/dialect.js`). Two replicas starting together therefore
 * both saw an unmigrated database, both replayed, and one died on
 * `type "actor_type" already exists` — leaving a container that refuses to
 * boot. This file said the opposite of that for the whole of Phase 1.
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres, { type Sql } from 'postgres';

const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../drizzle');

/**
 * The ledger. Must match `migrations` in drizzle.config.ts exactly, so that
 * `pnpm db:migrate` (drizzle-kit) and this function keep one set of books.
 */
const LEDGER = { schema: 'public', table: '__drizzle_migrations' } as const;

/**
 * Where the ORM migrator wrote before `5ab8315` — drizzle's own default, which
 * this function used to inherit. See `adoptLegacyLedger`.
 */
const LEGACY = { schema: 'drizzle', table: '__drizzle_migrations' } as const;

/**
 * Advisory lock key for the whole migration run.
 *
 * Arbitrary but fixed. The only requirement is that every process migrating a
 * given database picks the same number — an old replica and a new one holding
 * different keys would not exclude each other, which is the one thing this
 * exists to do. So it never changes.
 */
const MIGRATION_LOCK = 8_215_309_471_002;

/**
 * Carry a pre-`5ab8315` database's history across to the ledger this now reads.
 *
 * `5ab8315` pinned the ORM migrator to `public.__drizzle_migrations` so it would
 * agree with drizzle-kit. It fixed the disagreement going forward and stranded
 * every database migrated before it: the history sits in
 * `drizzle.__drizzle_migrations`, the new ledger is empty, and drizzle decides
 * nothing has been applied and replays migration 0000 into a schema that
 * already has all 51 tables. The first statement is `CREATE TYPE
 * "public"."actor_type"`, so that is where it dies.
 *
 * CI never saw it, because CI starts a clean Postgres every run. Every
 * *existing* install does: the container entrypoint calls this function, so a
 * routine `docker compose pull && up` on a healthy database fails to migrate
 * and the server refuses to start. That is the self-host contract broken by an
 * upgrade, which is worse than the bug being fixed.
 *
 * Deduplicated on `(hash, created_at)` with `is not distinct from`, so running
 * it twice copies nothing the second time, and a database that somehow used
 * both ledgers gets the union rather than a replay. `=` would not do: it yields
 * NULL rather than true for a NULL `created_at`, and would copy such a row
 * again on every boot.
 *
 * Returns how many records it moved, which is 0 on every fresh install.
 */
async function adoptLegacyLedger(client: Sql): Promise<number> {
  const [legacy] = await client`
    select to_regclass(${`${LEGACY.schema}.${LEGACY.table}`}) is not null as present
  `;
  if (!legacy?.present) return 0;

  // Created here rather than left to drizzle, which creates it further down but
  // only after reading it — there would be nothing to insert into yet.
  await client`create schema if not exists ${client(LEDGER.schema)}`;
  await client`
    create table if not exists ${client(LEDGER.schema)}.${client(LEDGER.table)} (
      id serial primary key,
      hash text not null,
      created_at bigint
    )
  `;

  const copied = await client`
    insert into ${client(LEDGER.schema)}.${client(LEDGER.table)} (hash, created_at)
    select legacy.hash, legacy.created_at
      from ${client(LEGACY.schema)}.${client(LEGACY.table)} as legacy
     where not exists (
       select 1
         from ${client(LEDGER.schema)}.${client(LEDGER.table)} as adopted
        where (adopted.hash, adopted.created_at)
              is not distinct from (legacy.hash, legacy.created_at)
     )
     order by legacy.created_at
    returning id
  `;

  return copied.length;
}

/**
 * Bind the profile triggers to GoTrue's `auth.users` (migration 0003).
 *
 * After every run, under the same lock, because the table may not exist yet:
 * on a first boot the app can migrate before GoTrue has created its schema,
 * and in tests there is no GoTrue at all. The function is idempotent and
 * answers false when there is nothing to bind to, so a wrong boot order heals
 * on the next start instead of failing this one.
 */
async function installAuthHooks(client: Sql): Promise<boolean> {
  const [row] = await client<{ installed: boolean }[]>`
    select public.stoop_install_auth_hooks() as installed
  `;
  return row?.installed === true;
}

export interface MigrationResult {
  /** Whether the profile triggers are bound to `auth.users` (false: GoTrue has not run yet). */
  authHooks: boolean;
}

export async function runMigrations(connectionString: string): Promise<MigrationResult> {
  // max: 1 — the migrator must run every statement on one connection, and a
  // pool would let DDL land out of order across connections. It is also what
  // makes the session-level advisory lock below cover the whole run: a pool
  // could take the lock on one connection and migrate on another.
  const client = postgres(connectionString, { max: 1, onnotice: () => {} });

  try {
    // Session-level, not transaction-level. drizzle's migrate() spans several
    // statements and only some of them are in a transaction, so a
    // `pg_advisory_xact_lock` would be released before the run it is guarding
    // had finished.
    await client`select pg_advisory_lock(${MIGRATION_LOCK})`;

    try {
      const adopted = await adoptLegacyLedger(client);
      if (adopted > 0) {
        console.log(
          `Adopted ${adopted} migration record(s) from the legacy "${LEGACY.schema}" ledger.`,
        );
      }

      await migrate(drizzle(client), {
        migrationsFolder: MIGRATIONS_DIR,
        migrationsTable: LEDGER.table,
        migrationsSchema: LEDGER.schema,
      });

      return { authHooks: await installAuthHooks(client) };
    } finally {
      await client`select pg_advisory_unlock(${MIGRATION_LOCK})`;
    }
  } finally {
    // Closing the connection would release the lock anyway; unlocking above is
    // explicit so the lock's lifetime is readable rather than incidental.
    await client.end({ timeout: 5 });
  }
}

// Only run when executed directly, so importing this module in a test or a
// script does not migrate the database as a side effect.
// `pathToFileURL` rather than string-concatenating `file://`: the latter breaks
// on any install path containing a space or a non-ASCII character, which is a
// perfectly ordinary thing for a home directory to contain.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.DATABASE_URL;

  if (!url) {
    console.error('DATABASE_URL is not set. Cannot run migrations.');
    process.exit(1);
  }

  runMigrations(url)
    .then(({ authHooks }) => {
      console.log('Migrations applied.');
      if (!authHooks) {
        console.warn(
          'Sign-in profiles are not linked yet: GoTrue has not created auth.users. ' +
            'They are linked on the next start, after GoTrue has run.',
        );
      }
      process.exit(0);
    })
    .catch((error: unknown) => {
      console.error('Migration failed. The database was not changed.');
      console.error(error instanceof Error ? error.message : error);
      // Exit non-zero so the container entrypoint aborts rather than starting
      // a server against a schema it does not understand.
      process.exit(1);
    });
}
