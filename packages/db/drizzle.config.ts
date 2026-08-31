import { defineConfig } from 'drizzle-kit';

/**
 * drizzle-kit configuration.
 *
 * `DATABASE_URL` is the only required environment variable — the compose stack
 * sets it for every container, and `install.sh` generates it on first run.
 *
 * Note on extensions: drizzle-kit does not emit `CREATE EXTENSION`. The pgvector
 * and pg_trgm setup lives in the first, hand-written migration —
 * `pnpm db:generate:custom` scaffolds one. See README.
 */
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema/*.ts',
  out: './drizzle',
  dbCredentials: {
    url: process.env.DATABASE_URL ?? 'postgres://sprintwire:sprintwire@localhost:5432/sprintwire',
  },
  // Emit the extension types drizzle-kit must not try to manage itself.
  extensionsFilters: ['postgis'],
  schemaFilter: ['public'],
  migrations: {
    table: '__drizzle_migrations',
    schema: 'public',
  },
  verbose: true,
  strict: true,
});
