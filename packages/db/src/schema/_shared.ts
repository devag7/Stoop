/**
 * Shared column primitives for the SprintWire schema.
 *
 * Everything in this file is a *factory*: each helper returns a fresh column
 * builder so the same helper can be spread into many tables without any risk of
 * builder state leaking between definitions.
 *
 * This file intentionally exports no tables — drizzle-kit will pick it up via
 * the `./src/schema/*.ts` glob and simply find nothing to migrate.
 */

import { type SQL, sql } from 'drizzle-orm';
import { customType, jsonb, timestamp, uuid } from 'drizzle-orm/pg-core';

/* -------------------------------------------------------------------------- */
/*  Custom Postgres types                                                      */
/* -------------------------------------------------------------------------- */

/**
 * pgvector `vector(n)` column.
 *
 * Requires `CREATE EXTENSION IF NOT EXISTS vector;` — see README.
 * The driver representation is the pgvector text form: `[0.1,0.2,...]`.
 */
export const vector = customType<{
  data: number[];
  driverData: string;
  config: { dimensions: number };
}>({
  dataType(config) {
    if (!config?.dimensions) {
      throw new Error('vector() requires an explicit `dimensions` config');
    }
    return `vector(${config.dimensions})`;
  },
  toDriver(value: number[]): string {
    return `[${value.join(',')}]`;
  },
  fromDriver(value: string): number[] {
    // pgvector returns `[1,2,3]`; JSON.parse handles that shape directly.
    return JSON.parse(value) as number[];
  },
});

/**
 * Postgres full-text-search `tsvector` column.
 *
 * Always declared as a GENERATED ALWAYS ... STORED column in this schema, so it
 * is never written by the application. Read-only from TypeScript's point of view.
 */
export const tsvector = customType<{ data: string; driverData: string }>({
  dataType() {
    return 'tsvector';
  },
});

/** Raw binary column — used for Yjs document state and encrypted key material. */
export const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea';
  },
});

/* -------------------------------------------------------------------------- */
/*  Identifiers                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Primary key.
 *
 * NOTE: `gen_random_uuid()` produces a v4 UUID (random, no time ordering).
 * uuid v7 would be strictly preferable here — it is time-sortable, which keeps
 * B-tree inserts append-mostly and makes `ORDER BY id` a valid cheap proxy for
 * creation order on hot tables (messages, activity_log, ai_audit_log).
 * Postgres 17 has no built-in `uuidv7()`; adopting it means either the
 * `pg_uuidv7` extension (a fifth thing to install — see the four-container rule)
 * or generating IDs in the application layer. When either becomes acceptable,
 * change this single helper and every table inherits it.
 */
export const primaryId = () => uuid('id').primaryKey().defaultRandom();

/** Nullable FK-shaped uuid without a reference — used for polymorphic targets. */
export const polymorphicId = (name: string) => uuid(name);

/* -------------------------------------------------------------------------- */
/*  Timestamps                                                                 */
/* -------------------------------------------------------------------------- */

export const createdAtColumn = () =>
  timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow();

export const updatedAtColumn = () =>
  timestamp('updated_at', { withTimezone: true, mode: 'date' })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** `created_at` + `updated_at`. Spread into every table. */
export const timestamps = () => ({
  createdAt: createdAtColumn(),
  updatedAt: updatedAtColumn(),
});

/** Soft delete marker. Spread into every entity a user can "delete" in the UI. */
export const softDelete = () => ({
  deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }),
});

/* -------------------------------------------------------------------------- */
/*  AI / search cross-cutting columns                                          */
/* -------------------------------------------------------------------------- */

/** Embedding dimensionality. 1536 matches text-embedding-3-small / voyage-3-lite. */
export const EMBEDDING_DIMENSIONS = 1536 as const;

/**
 * Agent-visible summary blob. Populated asynchronously by the AI pipeline; the
 * shape is deliberately open because it evolves faster than migrations do.
 */
export interface AiContext {
  summary?: string;
  keywords?: string[];
  entities?: string[];
  model?: string;
  generatedAt?: string;
  [key: string]: unknown;
}

/**
 * The `embedding` + `ai_context` half of the cross-cutting contract.
 * The `search_tsv` half is declared per-table because its generation expression
 * depends on that table's own text columns.
 */
export const aiColumns = () => ({
  embedding: vector('embedding', { dimensions: EMBEDDING_DIMENSIONS }),
  aiContext: jsonb('ai_context').$type<AiContext>(),
});

/**
 * Declare a GENERATED ALWAYS AS ... STORED tsvector.
 *
 * `expression` must be immutable — use the two-argument `to_tsvector('english', …)`
 * form (the one-argument form depends on `default_text_search_config` and Postgres
 * will reject it in a generated column).
 */
export const searchTsvColumn = (expression: SQL) =>
  tsvector('search_tsv').generatedAlwaysAs(expression);

/**
 * Concatenate weighted `setweight(to_tsvector(...))` fragments into a single
 * generation expression. Column names are raw SQL identifiers (snake_case), not
 * drizzle column references, so the expression stays self-contained and avoids a
 * circular reference to the table currently being defined.
 */
export const tsvExpression = (
  ...parts: Array<[column: string, weight: 'A' | 'B' | 'C' | 'D']>
): SQL =>
  sql.raw(
    parts
      .map(([c, w]) => `setweight(to_tsvector('english', coalesce(${c}, '')), '${w}')`)
      .join(' || '),
  );

/* -------------------------------------------------------------------------- */
/*  Ordering                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Fractional ordering key. Doubles let a drag-and-drop reorder write a single
 * row (midpoint between neighbours) instead of renumbering a whole column.
 */
export const SORT_ORDER_STEP = 65536 as const;
