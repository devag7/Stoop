/**
 * Workspace scoping for row-level security.
 *
 * Migration `0002_row_level_security.sql` puts a policy on every tenant-scoped
 * table reading:
 *
 *   workspace_id = nullif(current_setting('sprintwire.workspace_id', true), '')::uuid
 *
 * Something has to set that. This module is the only supported way to, and it
 * is deliberately the *only* way — a bare `SET` scattered through the codebase
 * is how the leak in {@link withWorkspaceScope}'s doc comment happens.
 *
 * See README, "Tenancy", and the header of the migration.
 */

import { sql } from 'drizzle-orm';

import type { Database, Transaction } from './client.js';

/**
 * The Postgres run-time parameter the policies read.
 *
 * Custom parameter names must contain a dot, and the prefix must not collide
 * with an extension's namespace. Changing this string is a breaking change: it
 * has to move in lockstep with every policy in the database.
 */
export const WORKSPACE_SCOPE_SETTING = 'sprintwire.workspace_id';

/**
 * Postgres will happily store any text in a custom setting; the policy only
 * fails when it tries to cast. Catching a malformed id here turns a confusing
 * `invalid input syntax for type uuid` raised from inside an unrelated query
 * into an error that names the actual mistake.
 */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Run `fn` inside a transaction scoped to one workspace.
 *
 * ```ts
 * const board = await withWorkspaceScope(db, ctx.workspace.id, (tx) =>
 *   tx.select().from(workItems).where(eq(workItems.projectId, projectId)),
 * );
 * ```
 *
 * Note what the example does *not* say: `eq(workItems.workspaceId, …)`. The
 * policy applies that. Application filtering stays in the hot paths anyway so
 * the planner can use a composite index led by `workspace_id` — see README —
 * but forgetting it is now a performance bug rather than a cross-tenant leak.
 *
 * ## Why a transaction, and why `set_config(…, true)`
 *
 * The third argument to `set_config` is `is_local`. `true` scopes the setting
 * to the current transaction, exactly like `SET LOCAL`, and Postgres discards it
 * at commit or rollback.
 *
 * With `false` the setting sticks to the *connection*. Under a pool that is a
 * live cross-tenant leak and a nasty one: request 1 scopes the connection to
 * workspace A and returns it to the pool; request 2 for workspace B picks the
 * same connection up, and if anything on that path forgets to re-scope — an
 * early return, a read before the scope is set, a background job sharing the
 * pool — it reads A's rows with B's credentials and nothing raises. The bug
 * surfaces as a customer seeing another customer's board, intermittently, in
 * proportion to load.
 *
 * `true` makes that structurally impossible: there is no state left on the
 * connection to leak. The transaction is not incidental — a transaction-local
 * setting needs a transaction to be local to. Outside one, `is_local = true`
 * applies to the implicit single-statement transaction and is gone before the
 * next statement runs, which would leave every query unscoped and returning
 * nothing.
 *
 * `packages/db/src/rls.test.ts` covers exactly this: two sequential scopes on a
 * pool pinned to one connection, asserting the second sees only its own rows and
 * that an unscoped read afterwards sees none.
 *
 * ## Reads and writes both
 *
 * The policy is `FOR ALL` with a `WITH CHECK`, so writes need the scope too. An
 * `INSERT` outside `withWorkspaceScope` fails with "new row violates row-level
 * security policy" rather than landing in the wrong tenant. Background workers
 * are not exempt: a BullMQ embedding backfill opens its transaction the same
 * way. There is no trusted path.
 *
 * @param db          A pool-backed handle from {@link createDb}. Not a
 *                    transaction — see the note below.
 * @param workspaceId The tenant to scope to. Must be a UUID.
 * @param fn          Receives the scoped transaction. Every query it issues
 *                    must go through this handle; a query sent through the outer
 *                    `db` runs on a different connection with no scope and will
 *                    see nothing.
 */
export async function withWorkspaceScope<T>(
  db: Database,
  workspaceId: string,
  fn: (tx: Transaction) => Promise<T>,
): Promise<T> {
  if (!UUID_PATTERN.test(workspaceId)) {
    throw new Error(
      `withWorkspaceScope: expected a UUID workspace id, received ${JSON.stringify(workspaceId)}.`,
    );
  }

  return db.transaction(async (tx) => {
    // Parameterised, not interpolated. The UUID check above is a diagnostic;
    // this is the thing that makes injection impossible.
    await tx.execute(sql`select set_config(${WORKSPACE_SCOPE_SETTING}, ${workspaceId}, true)`);

    return fn(tx);
  });
}

/**
 * The workspace the given transaction is scoped to, or `null` if it is unscoped.
 *
 * A debugging and assertion aid — for a guard clause in a worker, or a test that
 * wants to prove the scope is really gone. Ordinary application code should not
 * need it: if you are reading the scope back to decide something, the decision
 * probably belongs to the caller that set it.
 */
export async function currentWorkspaceScope(tx: Transaction): Promise<string | null> {
  const rows = await tx.execute<{ workspace_id: string | null }>(
    sql`select nullif(current_setting(${WORKSPACE_SCOPE_SETTING}, true), '') as workspace_id`,
  );

  return rows[0]?.workspace_id ?? null;
}
