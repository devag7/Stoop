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
 *   -e POSTGRES_PASSWORD=t -e POSTGRES_USER=stoop -e POSTGRES_DB=stoop \
 *   -p 55433:5432 pgvector/pgvector:pg17
 *
 * TEST_DATABASE_URL="postgres://stoop:t@localhost:55433/stoop" \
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
 * So `beforeAll` creates a throwaway login role in `stoop_app` — not the
 * owner, not superuser, NOBYPASSRLS — and every isolation assertion runs on a
 * pool connected as that role. The first test asserts those three properties
 * before anything else, so if the setup ever regresses to "we were the owner all
 * along" the suite fails loudly instead of passing vacuously.
 */

import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import type postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type Database, createClient, createDb } from './client.js';
import { runMigrations } from './migrate.js';
import { currentWorkspaceScope, withWorkspaceScope } from './scoped.js';

/* -------------------------------------------------------------------------- */
/*  Connectivity probe                                                         */
/* -------------------------------------------------------------------------- */

const ADMIN_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

/** A login identity for the app role. Recreated per run, dropped afterwards. */
const APP_ROLE = 'stoop_rls_test';
const APP_PASSWORD = 'rls-test-only';

async function probe(url: string | undefined): Promise<string | null> {
  if (!url) {
    return 'neither TEST_DATABASE_URL nor DATABASE_URL is set';
  }

  const client = createClient(url, {
    max: 1,
    connectTimeout: 5,
    clientOptions: { onnotice: () => {} },
  });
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
      '    -e POSTGRES_USER=stoop -e POSTGRES_DB=stoop \\',
      '    -p 55433:5432 pgvector/pgvector:pg17',
      '  export TEST_DATABASE_URL=postgres://stoop:t@localhost:55433/stoop',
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
/** Channel counts per workspace. Different on purpose — an off-by-one that
 *  swapped the two workspaces would otherwise still produce a matching count. */
const ITEMS_IN_A = 3;
const ITEMS_IN_B = 5;

let admin: postgres.Sql;
let app: Database;

describe.skipIf(unreachable !== null)('row-level security', () => {
  beforeAll(async () => {
    // biome-ignore lint/style/noNonNullAssertion: describe.skipIf guarantees this ran only when set.
    const adminUrl = ADMIN_URL!;

    await runMigrations(process.env.TEST_MIGRATION_DATABASE_URL ?? adminUrl);

    // Through `createClient`, so it follows DATABASE_POOL_MODE like the app's
    // own clients: behind a transaction pooler a named prepared statement made
    // on one server connection is missing on the next.
    admin = createClient(adminUrl, { max: 1, clientOptions: { onnotice: () => {} } });

    // A login identity inside stoop_app. `DROP ... IF EXISTS` first so a
    // crashed previous run cannot leave a stale password behind.
    await admin.unsafe(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${APP_ROLE}') THEN
          EXECUTE 'GRANT ${APP_ROLE} TO ' || quote_ident(current_user);
          EXECUTE 'REASSIGN OWNED BY ${APP_ROLE} TO ' || quote_ident(current_user);
          EXECUTE 'DROP OWNED BY ${APP_ROLE}';
          EXECUTE 'DROP ROLE ${APP_ROLE}';
        END IF;
        EXECUTE 'CREATE ROLE ${APP_ROLE} LOGIN PASSWORD ''${APP_PASSWORD}'' ' ||
                'NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT IN ROLE stoop_app';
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
    for (const [ws, count] of [
      [workspaceA, ITEMS_IN_A],
      [workspaceB, ITEMS_IN_B],
    ] as const) {
      await admin.begin(async (tx) => {
        await tx`select set_config('stoop.workspace_id', ${ws}, true)`;
        for (let i = 1; i <= count; i += 1) {
          const name = `${ws === workspaceA ? 'a' : 'b'}-${i}`;
          await tx`
            insert into channels (workspace_id, name, slug)
            values (${ws}, ${name}, ${name})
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
          await tx`select set_config('stoop.workspace_id', ${ws}, true)`;
          await tx`delete from channels where workspace_id = ${ws}`;
        });
      }
      await admin`delete from workspaces where id in (${workspaceA}, ${workspaceB})`;
      await admin`delete from organizations where id = ${orgId}`;
      await admin`delete from users where id = ${userId}`;
      await admin.unsafe(`
        DO $$
        BEGIN
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${APP_ROLE}') THEN
            EXECUTE 'GRANT ${APP_ROLE} TO ' || quote_ident(current_user);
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
          from pg_class where oid = 'public.channels'::regclass
      `;
      expect(owner?.owner, 'test role must not own channels').not.toBe(role?.current_user);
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
        tx.execute<{ workspace_id: string }>(sql`select workspace_id from channels`),
      );
      const inB = await withWorkspaceScope(app, workspaceB, (tx) =>
        tx.execute<{ workspace_id: string }>(sql`select workspace_id from channels`),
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
        tx.execute(sql`select id from channels where workspace_id = ${workspaceB}`),
      );

      expect(rows).toHaveLength(0);
    });

    it('cannot UPDATE or DELETE another workspace rows', async () => {
      const before = await withWorkspaceScope(app, workspaceB, (tx) =>
        tx.execute(sql`select id from channels`),
      );

      await withWorkspaceScope(app, workspaceA, async (tx) => {
        await tx.execute(
          sql`update channels set name = 'stolen' where workspace_id = ${workspaceB}`,
        );
        await tx.execute(sql`delete from channels where workspace_id = ${workspaceB}`);
      });

      const after = await withWorkspaceScope(app, workspaceB, (tx) =>
        tx.execute<{ name: string }>(sql`select id, name from channels`),
      );

      expect(after).toHaveLength(before.length);
      expect(after.every((r) => r.name !== 'stolen')).toBe(true);
    });

    it('cannot INSERT a row into another workspace', async () => {
      // This is what WITH CHECK buys. With USING alone the insert would succeed
      // and the row would simply be invisible to its own author.
      const reason = await rejectionReason(
        withWorkspaceScope(app, workspaceA, (tx) =>
          tx.execute(sql`
            insert into channels (workspace_id, name, slug)
            values (${workspaceB}, 'planted', 'planted')
          `),
        ),
      );

      expect(reason).toMatch(/new row violates row-level security policy/i);
    });
  });

  /* ------------------------------------------------------------------------ */

  describe('an unset scope returns nothing, rather than everything', () => {
    it('reads nothing when no scope has been set', async () => {
      const rows = await app.execute(sql`select id from channels`);

      // current_setting(name, true) yields NULL; `workspace_id = NULL` is NULL;
      // NULL is not TRUE, so no row qualifies. The one-argument form would have
      // raised here instead, and the usual "fix" for that raise fails open.
      expect(rows).toHaveLength(0);
    });

    it('does not raise when the setting has never been set', async () => {
      await expect(app.execute(sql`select count(*) from channels`)).resolves.toBeDefined();
    });

    it('treats an empty-string scope as no scope', async () => {
      const rows = await app.transaction(async (tx) => {
        await tx.execute(sql`select set_config('stoop.workspace_id', '', true)`);
        return tx.execute(sql`select id from channels`);
      });

      expect(rows).toHaveLength(0);
    });

    it('cannot INSERT with no scope set', async () => {
      const reason = await rejectionReason(
        app.execute(sql`
          insert into channels (workspace_id, name, slug)
          values (${workspaceA}, 'unscoped', 'unscoped')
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
        tx.execute<{ workspace_id: string }>(sql`select workspace_id from channels`),
      );
      const second = await withWorkspaceScope(app, workspaceB, (tx) =>
        tx.execute<{ workspace_id: string }>(sql`select workspace_id from channels`),
      );
      const third = await withWorkspaceScope(app, workspaceA, (tx) =>
        tx.execute<{ workspace_id: string }>(sql`select workspace_id from channels`),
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
        select nullif(current_setting('stoop.workspace_id', true), '') as scope
      `;
      expect(after?.scope).toBeNull();

      const rows = await app.execute(sql`select id from channels`);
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
        select nullif(current_setting('stoop.workspace_id', true), '') as scope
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

  describe('the global tables: the app role keeps its access, everybody else gets none', () => {
    it('reads users, organizations and workspaces unscoped', async () => {
      // A tighter policy would deadlock sign-in and the workspace switcher: no
      // session without a scope, no scope without a session. Migration 0012 says
      // "the app role may do everything here", and this proves it still can.
      const users = await app.execute(sql`select id from users where id = ${userId}`);
      const orgs = await app.execute(sql`select id from organizations where id = ${orgId}`);
      const spaces = await app.execute(
        sql`select id from workspaces where id in (${workspaceA}, ${workspaceB})`,
      );

      expect(users).toHaveLength(1);
      expect(orgs).toHaveLength(1);
      expect(spaces).toHaveLength(2);
    });

    it('writes them unscoped as the app does (profile edit, workspace rename)', async () => {
      await app.execute(sql`update users set name = 'RLS Fixture 2' where id = ${userId}`);
      await app.execute(sql`update workspaces set name = 'Workspace A2' where id = ${workspaceA}`);
      const [u] = await app.execute(sql`select name from users where id = ${userId}`);
      const [w] = await app.execute(sql`select name from workspaces where id = ${workspaceA}`);
      expect(u?.name).toBe('RLS Fixture 2');
      expect(w?.name).toBe('Workspace A2');
    });

    it('has row-level security on, so a role with no policy sees nothing', async () => {
      const rows = await admin<{ relname: string; relrowsecurity: boolean }[]>`
        select relname, relrowsecurity from pg_class
         where relnamespace = 'public'::regnamespace
           and relname in ('users', 'organizations', 'workspaces', '__drizzle_migrations')`;
      expect(rows.map((r) => r.relname).sort()).toEqual([
        '__drizzle_migrations',
        'organizations',
        'users',
        'workspaces',
      ]);
      for (const r of rows) expect(r.relrowsecurity, r.relname).toBe(true);

      // Same grants as the app role, but a role with no policy at all.
      await admin.unsafe(`
        DO $$ BEGIN
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stoop_rls_nopolicy') THEN
            EXECUTE 'GRANT stoop_rls_nopolicy TO ' || quote_ident(current_user);
            EXECUTE 'DROP OWNED BY stoop_rls_nopolicy'; EXECUTE 'DROP ROLE stoop_rls_nopolicy';
          END IF;
          CREATE ROLE stoop_rls_nopolicy NOLOGIN NOSUPERUSER NOBYPASSRLS;
          EXECUTE 'GRANT stoop_rls_nopolicy TO ' || quote_ident(current_user);
        END $$;
        GRANT USAGE ON SCHEMA public TO stoop_rls_nopolicy;
        GRANT SELECT ON users, organizations, workspaces TO stoop_rls_nopolicy;`);
      try {
        const seen = await admin.begin(async (tx) => {
          await tx.unsafe('SET LOCAL ROLE stoop_rls_nopolicy');
          const u = await tx`select id from users`;
          const o = await tx`select id from organizations`;
          const w = await tx`select id from workspaces`;
          return [u.length, o.length, w.length];
        });
        expect(seen).toEqual([0, 0, 0]);
      } finally {
        await admin.unsafe('DROP OWNED BY stoop_rls_nopolicy; DROP ROLE stoop_rls_nopolicy');
      }
    });
  });
});
