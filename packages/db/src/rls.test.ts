/**
 * Row-level security, proved against a real Postgres.
 *
 * There is no way to test this without a database. Postgres is the thing under
 * test — a mock would assert that the mock works.
 *
 * ## How to run it
 *
 * ```sh
 * docker run -d --name rlstest \
 *   -e POSTGRES_PASSWORD=t -e POSTGRES_USER=sprintwire -e POSTGRES_DB=sprintwire \
 *   -p 55433:5432 pgvector/pgvector:pg17
 *
 * TEST_DATABASE_URL="postgres://sprintwire:t@localhost:55433/sprintwire" \
 *   node_modules/.bin/vitest run
 * ```
 *
 * With no database reachable the suite SKIPS with a message saying so. It does
 * not pass. A security test that goes green because it could not connect is
 * worse than no test — it is a false all-clear on the exact control it was
 * written to guard.
 *
 * ## Why the tests connect as a second role
 *
 * RLS does not apply to a superuser, does not apply to a role with BYPASSRLS,
 * and does not apply to a table's owner unless FORCE ROW LEVEL SECURITY is set.
 * The migration sets FORCE, but the owner path is still the wrong thing to test
 * through, and the container's `POSTGRES_USER` is a superuser, for whom no
 * amount of FORCE does anything.
 *
 * So `beforeAll` creates a throwaway login role in `sprintwire_app` — not the
 * owner, not superuser, NOBYPASSRLS — and every isolation assertion runs on a
 * pool connected as that role. The first test asserts those three properties
 * before anything else, so if the setup ever regresses to "we were the owner all
 * along" the suite fails loudly instead of passing vacuously.
 */

import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type Database, createDb } from './client.js';
import { runMigrations } from './migrate.js';
import { currentWorkspaceScope, withWorkspaceScope } from './scoped.js';

/* -------------------------------------------------------------------------- */
/*  Connectivity probe                                                         */
/* -------------------------------------------------------------------------- */

const ADMIN_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

/** A login identity for the app role. Recreated per run, dropped afterwards. */
const APP_ROLE = 'sprintwire_rls_test';
const APP_PASSWORD = 'rls-test-only';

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
  // Not console.log: this has to be visible in a CI log that only keeps stderr,
  // and it is a warning about reduced coverage, not routine output.
  console.warn(
    [
      '',
      'SKIPPED: packages/db/src/rls.test.ts needs a real Postgres.',
      `  reason: ${unreachable}`,
      '',
      '  docker run -d --name rlstest -e POSTGRES_PASSWORD=t \\',
      '    -e POSTGRES_USER=sprintwire -e POSTGRES_DB=sprintwire \\',
      '    -p 55433:5432 pgvector/pgvector:pg17',
      '  export TEST_DATABASE_URL=postgres://sprintwire:t@localhost:55433/sprintwire',
      '',
      '  Tenant isolation was NOT verified by this run.',
      '',
    ].join('\n'),
  );
}

/**
 * The reason a promise rejected, following the `cause` chain.
 *
 * Drizzle wraps a driver failure in its own `Failed query: …` error and hangs
 * the Postgres error off `cause`, so a naive `rejects.toThrow(/row-level
 * security/)` matches the wrapper's text and fails even though the policy did
 * exactly its job. Flattening the chain asserts on what Postgres actually said.
 */
async function rejectionReason(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return '<the statement was NOT rejected>';
  } catch (error) {
    const messages: string[] = [];
    let current: unknown = error;
    while (current instanceof Error) {
      messages.push(current.message);
      current = current.cause;
    }
    return messages.join(' | ');
  }
}

/** The same server, same database, but authenticated as the non-owner app role. */
function appRoleUrl(adminUrl: string): string {
  const url = new URL(adminUrl);
  url.username = APP_ROLE;
  url.password = APP_PASSWORD;
  return url.toString();
}

/* -------------------------------------------------------------------------- */
/*  Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

const workspaceA = randomUUID();
const workspaceB = randomUUID();
const orgId = randomUUID();
const userId = randomUUID();
const projectA = randomUUID();
const projectB = randomUUID();

/** Item counts per workspace. Different on purpose — an off-by-one that swapped
 *  the two workspaces would otherwise still produce a matching count. */
const ITEMS_IN_A = 3;
const ITEMS_IN_B = 5;

let admin: postgres.Sql;
let app: Database;

describe.skipIf(unreachable !== null)('row-level security', () => {
  beforeAll(async () => {
    // biome-ignore lint/style/noNonNullAssertion: describe.skipIf guarantees this ran only when set.
    const adminUrl = ADMIN_URL!;

    await runMigrations(adminUrl);

    admin = postgres(adminUrl, { max: 1, onnotice: () => {} });

    // A login identity inside sprintwire_app. `DROP ... IF EXISTS` first so a
    // crashed previous run cannot leave a stale password behind.
    await admin.unsafe(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${APP_ROLE}') THEN
          EXECUTE 'REASSIGN OWNED BY ${APP_ROLE} TO ' || quote_ident(current_user);
          EXECUTE 'DROP OWNED BY ${APP_ROLE}';
          EXECUTE 'DROP ROLE ${APP_ROLE}';
        END IF;
        EXECUTE 'CREATE ROLE ${APP_ROLE} LOGIN PASSWORD ''${APP_PASSWORD}'' ' ||
                'NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT IN ROLE sprintwire_app';
      END
      $$;
    `);

    // Global tables: exempt from RLS, so the owner can write them directly.
    await admin`
      insert into users (id, name, email, email_verified)
      values (${userId}, 'RLS Fixture', ${`rls-${userId}@example.test`}, true)
      on conflict (id) do nothing
    `;
    await admin`
      insert into organizations (id, name, slug)
      values (${orgId}, 'RLS Fixture Org', ${`rls-org-${orgId}`})
      on conflict (id) do nothing
    `;
    for (const [id, name] of [
      [workspaceA, 'Workspace A'],
      [workspaceB, 'Workspace B'],
    ] as const) {
      await admin`
        insert into workspaces (id, organization_id, name, slug)
        values (${id}, ${orgId}, ${name}, ${`rls-ws-${id}`})
        on conflict (id) do nothing
      `;
    }

    // Tenant tables: FORCE RLS applies to the owner too, so even this seeding
    // has to declare a scope. That it must is itself part of the contract.
    for (const [ws, project, count] of [
      [workspaceA, projectA, ITEMS_IN_A],
      [workspaceB, projectB, ITEMS_IN_B],
    ] as const) {
      await admin.begin(async (tx) => {
        await tx`select set_config('sprintwire.workspace_id', ${ws}, true)`;
        await tx`
          insert into projects (id, workspace_id, name, key)
          values (${project}, ${ws}, 'Fixture', ${`F${ws.slice(0, 4)}`})
        `;
        for (let i = 1; i <= count; i += 1) {
          await tx`
            insert into work_items (workspace_id, project_id, sequence, title)
            values (${ws}, ${project}, ${i}, ${`${ws === workspaceA ? 'A' : 'B'}-${i}`})
          `;
        }
      });
    }

    app = createDb(appRoleUrl(adminUrl), { max: 1 });
  }, 60_000);

  afterAll(async () => {
    await app?.$client.end({ timeout: 5 });

    if (admin) {
      // Tear the fixtures down as the owner, in scope, then drop the role.
      for (const ws of [workspaceA, workspaceB]) {
        await admin.begin(async (tx) => {
          await tx`select set_config('sprintwire.workspace_id', ${ws}, true)`;
          await tx`delete from work_items where workspace_id = ${ws}`;
          await tx`delete from projects where workspace_id = ${ws}`;
        });
      }
      await admin`delete from workspaces where id in (${workspaceA}, ${workspaceB})`;
      await admin`delete from organizations where id = ${orgId}`;
      await admin`delete from users where id = ${userId}`;
      await admin.unsafe(`
        DO $$
        BEGIN
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${APP_ROLE}') THEN
            EXECUTE 'REASSIGN OWNED BY ${APP_ROLE} TO ' || quote_ident(current_user);
            EXECUTE 'DROP OWNED BY ${APP_ROLE}';
            EXECUTE 'DROP ROLE ${APP_ROLE}';
          END IF;
        END
        $$;
      `);
      await admin.end({ timeout: 5 });
    }
  }, 60_000);

  /* ------------------------------------------------------------------------ */

  describe('the test role is actually subject to RLS', () => {
    it('is not a superuser, does not have BYPASSRLS, and does not own the tables', async () => {
      const [role] = await app.$client<
        { rolsuper: boolean; rolbypassrls: boolean; current_user: string }[]
      >`
        select rolsuper, rolbypassrls, current_user
          from pg_roles where rolname = current_user
      `;

      // If any of these three flips, every assertion below becomes meaningless.
      expect(role?.rolsuper, 'test role must not be superuser').toBe(false);
      expect(role?.rolbypassrls, 'test role must not have BYPASSRLS').toBe(false);

      const [owner] = await app.$client<{ owner: string }[]>`
        select pg_get_userbyid(relowner) as owner
          from pg_class where oid = 'public.work_items'::regclass
      `;
      expect(owner?.owner, 'test role must not own work_items').not.toBe(role?.current_user);
    });

    it('has every workspace_id table enabled AND forced', async () => {
      const rows = await app.$client<{ relname: string }[]>`
        select c.relname
          from pg_class c
          join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relkind = 'r'
           and exists (
             select 1 from pg_attribute a
              where a.attrelid = c.oid and a.attname = 'workspace_id'
                and a.attnum > 0 and not a.attisdropped
           )
           and (not c.relrowsecurity or not c.relforcerowsecurity)
      `;

      // ENABLE without FORCE is the failure that looks exactly like success.
      expect(rows.map((r) => r.relname)).toEqual([]);
    });
  });

  /* ------------------------------------------------------------------------ */

  describe('isolation', () => {
    it('a query scoped to A cannot see B, and vice versa', async () => {
      const inA = await withWorkspaceScope(app, workspaceA, (tx) =>
        tx.execute<{ workspace_id: string }>(sql`select workspace_id from work_items`),
      );
      const inB = await withWorkspaceScope(app, workspaceB, (tx) =>
        tx.execute<{ workspace_id: string }>(sql`select workspace_id from work_items`),
      );

      expect(inA).toHaveLength(ITEMS_IN_A);
      expect(new Set(inA.map((r) => r.workspace_id))).toEqual(new Set([workspaceA]));

      expect(inB).toHaveLength(ITEMS_IN_B);
      expect(new Set(inB.map((r) => r.workspace_id))).toEqual(new Set([workspaceB]));
    });

    it('an explicit WHERE for another workspace still returns nothing', async () => {
      // The policy ANDs with the query's own predicate; it is not something the
      // caller can widen by asking nicely.
      const rows = await withWorkspaceScope(app, workspaceA, (tx) =>
        tx.execute(sql`select id from work_items where workspace_id = ${workspaceB}`),
      );

      expect(rows).toHaveLength(0);
    });

    it('cannot UPDATE or DELETE another workspace rows', async () => {
      const before = await withWorkspaceScope(app, workspaceB, (tx) =>
        tx.execute(sql`select id from work_items`),
      );

      await withWorkspaceScope(app, workspaceA, async (tx) => {
        await tx.execute(
          sql`update work_items set title = 'stolen' where workspace_id = ${workspaceB}`,
        );
        await tx.execute(sql`delete from work_items where workspace_id = ${workspaceB}`);
      });

      const after = await withWorkspaceScope(app, workspaceB, (tx) =>
        tx.execute<{ title: string }>(sql`select id, title from work_items`),
      );

      expect(after).toHaveLength(before.length);
      expect(after.every((r) => r.title !== 'stolen')).toBe(true);
    });

    it('cannot INSERT a row into another workspace', async () => {
      // This is what WITH CHECK buys. With USING alone the insert would succeed
      // and the row would simply be invisible to its own author.
      const reason = await rejectionReason(
        withWorkspaceScope(app, workspaceA, (tx) =>
          tx.execute(sql`
            insert into work_items (workspace_id, project_id, sequence, title)
            values (${workspaceB}, ${projectB}, 999, 'planted')
          `),
        ),
      );

      expect(reason).toMatch(/new row violates row-level security policy/i);
    });
  });

  /* ------------------------------------------------------------------------ */

  describe('an unset scope returns nothing, rather than everything', () => {
    it('reads nothing when no scope has been set', async () => {
      const rows = await app.execute(sql`select id from work_items`);

      // current_setting(name, true) yields NULL; `workspace_id = NULL` is NULL;
      // NULL is not TRUE, so no row qualifies. The one-argument form would have
      // raised here instead, and the usual "fix" for that raise fails open.
      expect(rows).toHaveLength(0);
    });

    it('does not raise when the setting has never been set', async () => {
      await expect(app.execute(sql`select count(*) from work_items`)).resolves.toBeDefined();
    });

    it('treats an empty-string scope as no scope', async () => {
      const rows = await app.transaction(async (tx) => {
        await tx.execute(sql`select set_config('sprintwire.workspace_id', '', true)`);
        return tx.execute(sql`select id from work_items`);
      });

      expect(rows).toHaveLength(0);
    });

    it('cannot INSERT with no scope set', async () => {
      const reason = await rejectionReason(
        app.execute(sql`
          insert into work_items (workspace_id, project_id, sequence, title)
          values (${workspaceA}, ${projectA}, 998, 'unscoped')
        `),
      );

      // Writes fail closed as well as reads. An unscoped INSERT does not
      // quietly land somewhere.
      expect(reason).toMatch(/new row violates row-level security policy/i);
    });
  });

  /* ------------------------------------------------------------------------ */

  describe('the scope does not survive its transaction', () => {
    // `max: 1` on this pool means every statement below runs on the same
    // physical connection. That is the whole point: with `set_config(..., false)`
    // these assertions fail, and that failure is the pooled-connection leak.

    it('sequential transactions on one connection each see only their own tenant', async () => {
      const first = await withWorkspaceScope(app, workspaceA, (tx) =>
        tx.execute<{ workspace_id: string }>(sql`select workspace_id from work_items`),
      );
      const second = await withWorkspaceScope(app, workspaceB, (tx) =>
        tx.execute<{ workspace_id: string }>(sql`select workspace_id from work_items`),
      );
      const third = await withWorkspaceScope(app, workspaceA, (tx) =>
        tx.execute<{ workspace_id: string }>(sql`select workspace_id from work_items`),
      );

      expect(first.map((r) => r.workspace_id)).toEqual(Array(ITEMS_IN_A).fill(workspaceA));
      expect(second.map((r) => r.workspace_id)).toEqual(Array(ITEMS_IN_B).fill(workspaceB));
      expect(third.map((r) => r.workspace_id)).toEqual(Array(ITEMS_IN_A).fill(workspaceA));
    });

    it('leaves no scope behind on the connection after the transaction commits', async () => {
      await withWorkspaceScope(app, workspaceA, async (tx) => {
        expect(await currentWorkspaceScope(tx)).toBe(workspaceA);
      });

      const [after] = await app.$client<{ scope: string | null }[]>`
        select nullif(current_setting('sprintwire.workspace_id', true), '') as scope
      `;
      expect(after?.scope).toBeNull();

      const rows = await app.execute(sql`select id from work_items`);
      expect(rows).toHaveLength(0);
    });

    it('leaves no scope behind when the transaction rolls back', async () => {
      await expect(
        withWorkspaceScope(app, workspaceA, async (tx) => {
          await tx.execute(sql`select 1`);
          throw new Error('deliberate rollback');
        }),
      ).rejects.toThrow('deliberate rollback');

      const [after] = await app.$client<{ scope: string | null }[]>`
        select nullif(current_setting('sprintwire.workspace_id', true), '') as scope
      `;
      expect(after?.scope).toBeNull();
    });
  });

  /* ------------------------------------------------------------------------ */

  describe('withWorkspaceScope', () => {
    it('rejects a non-UUID workspace id before opening a transaction', async () => {
      await expect(
        withWorkspaceScope(app, "' or true --", async () => 'unreachable'),
      ).rejects.toThrow(/expected a UUID workspace id/);
    });

    it('returns the callback value', async () => {
      await expect(withWorkspaceScope(app, workspaceA, async () => 42)).resolves.toBe(42);
    });
  });

  /* ------------------------------------------------------------------------ */

  describe('deliberately global tables stay readable without a scope', () => {
    it('reads users, organizations and workspaces unscoped', async () => {
      // If these were policed, sign-in and the workspace switcher would deadlock:
      // no session without a scope, no scope without a session.
      const users = await app.execute(sql`select id from users where id = ${userId}`);
      const orgs = await app.execute(sql`select id from organizations where id = ${orgId}`);
      const spaces = await app.execute(
        sql`select id from workspaces where id in (${workspaceA}, ${workspaceB})`,
      );

      expect(users).toHaveLength(1);
      expect(orgs).toHaveLength(1);
      expect(spaces).toHaveLength(2);
    });
  });
});
