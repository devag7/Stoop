/**
 * What Postgres actually does with the board query, at ten thousand rows.
 *
 * This asserts on the **plan**, not the clock. A timing assertion on a shared
 * CI runner is a flake generator, and §10 of CONTEXT.md is blunt about
 * performance claims nobody measured — so the claim being made here is exactly
 * the one a plan can settle: the default board query does not sort.
 *
 * It would have caught the gap it exists to guard. `workItem.list` orders by
 * `sort_order` unless told otherwise, and until migration 0009 no index led
 * with it, so every board load filtered and then sorted whatever survived.
 * With eighteen seeded rows that is invisible in every way a test usually
 * looks — same results, same shape, microseconds.
 *
 * ```sh
 * TEST_DATABASE_URL="postgres://sprintwire:sprintwire_e2e@127.0.0.1:55432/sprintwire_e2e" \
 *   pnpm --filter @sprintwire/api test
 * ```
 *
 * SKIPS loudly with no database. It does not pass.
 */

import { randomUUID } from 'node:crypto';

import {
  type Database,
  closeDb,
  createDb,
  eq,
  organizations,
  projects,
  sql,
  users,
  workspaces,
} from '@sprintwire/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

/** How many rows a project has to have before a missing index shows up. */
const ROWS = 10_000;

async function probe(url: string | undefined): Promise<string | null> {
  if (!url) return 'neither TEST_DATABASE_URL nor DATABASE_URL is set';
  let db: Database | undefined;
  try {
    db = createDb(url);
    await db.execute('select 1');
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    if (db) await closeDb(db);
  }
}

const unreachable = await probe(DATABASE_URL);

if (unreachable) {
  console.warn(
    [
      '',
      'SKIPPED: packages/api/src/routers/work-item.plan.integration.test.ts needs a real Postgres.',
      `  reason: ${unreachable}`,
      '',
      '  The board query plan was NOT checked against a database by this run.',
      '',
    ].join('\n'),
  );
}

interface PlanNode {
  'Node Type': string;
  'Index Name'?: string;
  Plans?: PlanNode[];
}

/** Every node in the tree, so a Sort buried under a Limit is still found. */
function flatten(node: PlanNode): PlanNode[] {
  return [node, ...(node.Plans ?? []).flatMap(flatten)];
}

describe.skipIf(unreachable !== null)(`the board query, over ${ROWS} items`, () => {
  // biome-ignore lint/style/noNonNullAssertion: describe.skipIf guarantees this ran only when set.
  const url = DATABASE_URL!;
  let db: Database;
  let nodes: PlanNode[];

  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  const projectId = randomUUID();
  const userId = randomUUID();
  const suffix = randomUUID().slice(0, 8);

  beforeAll(async () => {
    db = createDb(url);

    await db
      .insert(organizations)
      .values({ id: organizationId, name: 'Plan', slug: `plan-${suffix}` });
    await db.insert(users).values({ id: userId, name: 'Ada', email: `ada-${suffix}@example.com` });
    await db
      .insert(workspaces)
      .values({ id: workspaceId, organizationId, name: 'Plan', slug: `plan-${suffix}` });
    await db
      .insert(projects)
      .values({ id: projectId, workspaceId, name: 'Platform', key: `PL${suffix.slice(0, 3)}` });

    // `generate_series` rather than ten thousand parameterised inserts: this
    // runs on every push, and the fixture is not the thing under test.
    await db.execute(sql`
      insert into work_items (workspace_id, project_id, sequence, title, sort_order, created_by_id)
      select ${workspaceId}::uuid,
             ${projectId}::uuid,
             i,
             'Item ' || i,
             i::double precision,
             ${userId}::uuid
        from generate_series(1, ${ROWS}) as i
    `);

    // Without statistics the planner is working from defaults and its choice
    // says nothing about what it would do in production.
    await db.execute(sql`analyze work_items`);

    /**
     * The predicate and ordering `workItem.list` issues for a board: a project,
     * the default `sort_order` ordering, the two soft-delete filters, and the
     * limit + 1 it uses to detect another page.
     */
    const explained = await db.execute<{ 'QUERY PLAN': unknown }>(sql`
      explain (format json)
      select id, title, sort_order
        from work_items
       where workspace_id = ${workspaceId}
         and project_id = ${projectId}
         and deleted_at is null
         and archived_at is null
       order by sort_order asc, id asc
       limit 51
    `);

    // node-postgres hands back the json column already parsed, as a one-element
    // array holding the plan wrapper.
    const raw = (explained as unknown as Array<Record<string, unknown>>)[0]?.['QUERY PLAN'];
    const wrapper = (Array.isArray(raw) ? raw[0] : raw) as { Plan: PlanNode };
    nodes = flatten(wrapper.Plan);
  }, 180_000);

  afterAll(async () => {
    if (!db) return;
    // Cascades to projects and work_items.
    await db.delete(organizations).where(eq(organizations.id, organizationId));
    await db.delete(users).where(eq(users.id, userId));
    await closeDb(db);
  }, 60_000);

  it('reads the ordering off an index instead of sorting', async () => {
    // The whole point. A `Sort` here means every board load sorts the project,
    // and the bigger the project the longer it takes — the cost nobody sees
    // until a customer has a year of history.
    const sorts = nodes.filter((node) => node['Node Type'] === 'Sort');
    expect(sorts.map((node) => node['Node Type'])).toEqual([]);
  });

  it('uses the index built for this ordering', async () => {
    // Named rather than merely "some index", because the failure worth
    // catching is a *different* index being chosen after somebody adds one:
    // that reads as fine and is a plan nobody intended.
    const used = nodes.map((node) => node['Index Name']).filter(Boolean);
    expect(used).toContain('work_items_workspace_project_sort_idx');
  });

  it('never reads the whole table for one project', async () => {
    // A sequential scan over every work item in the workspace to render one
    // project's board is the shape this stops being about ordering and starts
    // being about the tenancy predicate not being usable.
    const scans = nodes.filter((node) => node['Node Type'] === 'Seq Scan');
    expect(scans.map((node) => node['Node Type'])).toEqual([]);
  });
});
