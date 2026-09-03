/**
 * Migration entrypoint.
 *
 * The container entrypoint runs this before starting the server, so a fresh
 * install and an upgrade take the same path and neither needs a separate
 * migration job — which would be a fifth container. See docs/PROJECT.md §13.
 *
 *   node packages/db/dist/migrate.js
 *
 * Safe to run concurrently: drizzle takes a Postgres advisory lock, so if
 * several app replicas start at once, one migrates and the rest wait.
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../drizzle');

export async function runMigrations(connectionString: string): Promise<void> {
  // max: 1 — the migrator must run every statement on one connection, and a
  // pool would let DDL land out of order across connections.
  const client = postgres(connectionString, { max: 1, onnotice: () => {} });

  try {
    await migrate(drizzle(client), {
      migrationsFolder: MIGRATIONS_DIR,
      // Must match `migrations` in drizzle.config.ts exactly.
      //
      // The CLI (`pnpm db:migrate`) and this function are two ways into the
      // same database, and they keep separate bookkeeping unless told not to:
      // drizzle-kit was pinned to `public.__drizzle_migrations` while this
      // defaulted to the `drizzle` schema. Each therefore believed nothing had
      // been applied, so whichever ran second replayed every migration from
      // the beginning and died on `type "actor_type" already exists`.
      //
      // Not a test-only problem. The container entrypoint calls this, so an
      // operator who ran the CLI once and then started the container got a
      // migration failure and a server that refused to boot.
      migrationsTable: '__drizzle_migrations',
      migrationsSchema: 'public',
    });
  } finally {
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
    .then(() => {
      console.log('Migrations applied.');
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
