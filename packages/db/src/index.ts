/**
 * `@stoop/db` — the Stoop data layer.
 *
 * ```ts
 * import { createDb, channels, type Channel } from '@stoop/db';
 * ```
 *
 * Tables, enums and inferred row types are all re-exported from here.
 * `@stoop/db/schema` is the same surface without the client, for consumers
 * (drizzle-kit, the AI tool registry) that must not pull in a database
 * connection.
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

/**
 * Workspace scoping. `withWorkspaceScope` is the only supported way to satisfy
 * the row-level security policies added in `0002_row_level_security.sql` — see
 * README, "Tenancy".
 */
export {
  currentWorkspaceScope,
  WORKSPACE_SCOPE_SETTING,
  withWorkspaceScope,
} from './scoped.js';
export { bumpWorkspaceEventSeq, readWorkspaceEventSeq } from './event-seq.js';
export {
  GENERAL_CHANNEL,
  createGeneralChannel,
  joinDefaultChannels,
} from './default-channels.js';

/** GoTrue (Supabase Auth) admin API, for the seed, tests and invitations. */
export {
  createGoTrueAdmin,
  GoTrueError,
  serviceRoleToken,
  type CreateUserInput,
  type GoTrueAdmin,
  type GoTrueUser,
} from './gotrue.js';

export * from './schema/index.js';

/**
 * Re-exported so consumers can build query fragments (`eq`, `and`, `sql`, …)
 * without adding a direct dependency on a specific drizzle-orm version.
 *
 * `SQL` is part of that contract: collecting predicates into an explicitly
 * typed `SQL[]` is the idiom the routers use, and they should not have to
 * import drizzle-orm to name the type.
 */
export type { SQL, SQLWrapper } from 'drizzle-orm';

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
