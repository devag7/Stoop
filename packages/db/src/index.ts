/**
 * `@sprintwire/db` — the SprintWire data layer.
 *
 * ```ts
 * import { createDb, workItems, insertWorkItemSchema, type WorkItem } from '@sprintwire/db';
 * ```
 *
 * Tables, enums, inferred row types, and the drizzle-zod schemas are all
 * re-exported from here. `@sprintwire/db/schema` is the same surface without
 * the client, for consumers (drizzle-kit, the AI tool registry) that must not
 * pull in a database connection.
 */

export {
  closeDb,
  createClient,
  createDb,
  createDbFromClient,
  type CreateDbOptions,
  type Database,
  type Schema,
  type Transaction,
} from './client.js';

export * from './schema/index.js';

/**
 * Re-exported so consumers can build query fragments (`eq`, `and`, `sql`, …)
 * without adding a direct dependency on a specific drizzle-orm version.
 */
export {
  and,
  asc,
  between,
  count,
  countDistinct,
  desc,
  eq,
  exists,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  lte,
  max,
  min,
  ne,
  not,
  notInArray,
  or,
  sql,
  sum,
} from 'drizzle-orm';
