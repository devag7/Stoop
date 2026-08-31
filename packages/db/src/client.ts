/**
 * Database client factory.
 *
 * One connection pool per process. The returned instance is typed with the full
 * schema, so `db.query.workItems.findMany({ with: { assignees: true } })` is
 * fully inferred without any extra generics at the call site.
 */

import { type PostgresJsDatabase, drizzle } from 'drizzle-orm/postgres-js';
import postgres, { type Options, type Sql } from 'postgres';

import * as schema from './schema/index.js';

export type Schema = typeof schema;

/** The application-wide database handle. */
export type Database = PostgresJsDatabase<Schema> & { $client: Sql };

/**
 * A transaction handle. Domain services take this so they can be composed
 * inside a single `db.transaction(...)` without knowing whether they are the
 * outermost caller.
 */
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

export interface CreateDbOptions {
  /** Max pooled connections. Keep the sum across processes below Postgres' limit. */
  max?: number;
  /** Seconds a pooled connection may sit idle before it is closed. */
  idleTimeout?: number;
  /** Seconds to wait for a connection before failing. */
  connectTimeout?: number;
  /** `true` for a managed provider, `false` (default) for the compose stack. */
  ssl?: Options<Record<string, never>>['ssl'];
  /** Emit every statement. Wire this to the Pino logger in development only. */
  logger?: boolean;
  /** Escape hatch for anything postgres-js supports that is not surfaced above. */
  clientOptions?: Options<Record<string, never>>;
}

/**
 * Build the postgres-js client used by {@link createDb}.
 *
 * Exposed separately because the migrator and the Hocuspocus persistence hook
 * both want a raw `Sql` handle with a much smaller pool than the API server.
 */
export function createClient(connectionString: string, options: CreateDbOptions = {}): Sql {
  const {
    max = 10,
    idleTimeout = 30,
    connectTimeout = 10,
    ssl = false,
    clientOptions = {},
  } = options;

  return postgres(connectionString, {
    max,
    idle_timeout: idleTimeout,
    connect_timeout: connectTimeout,
    ssl,
    // Postgres enums, uuid[] and jsonb all round-trip as-is; no custom parsers.
    prepare: true,
    ...clientOptions,
  });
}

/**
 * Create a schema-typed drizzle instance.
 *
 * ```ts
 * const db = createDb(process.env.DATABASE_URL!);
 * const items = await db.query.workItems.findMany({ limit: 20 });
 * await db.$client.end(); // on shutdown
 * ```
 *
 * Every query issued through this handle must still be workspace-scoped by the
 * procedure layer. Row-level security is the backstop, not the only guard —
 * see README, "Tenancy".
 */
export function createDb(connectionString: string, options: CreateDbOptions = {}): Database {
  const client = createClient(connectionString, options);
  return drizzle(client, {
    schema,
    logger: options.logger ?? false,
  }) as Database;
}

/**
 * Wrap an existing postgres-js client. Use when the caller already owns the
 * pool — tests with a rolled-back transaction, or a worker sharing one socket.
 */
export function createDbFromClient(client: Sql, logger = false): Database {
  return drizzle(client, { schema, logger }) as Database;
}

/** Close the pool. Safe to call twice. */
export async function closeDb(db: Database): Promise<void> {
  await db.$client.end({ timeout: 5 });
}
