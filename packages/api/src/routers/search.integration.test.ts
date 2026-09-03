/**
 * Semantic search, against a real Postgres.
 *
 * The arm is raw pgvector — `<=>`, a `::vector` cast, an ORDER BY on a distance
 * expression. This repository has already shipped a predicate that thirty-one
 * green unit tests asserted on and Postgres rejected, because `exists()` does
 * not parenthesise a raw fragment (CONTEXT.md §10). A fake that renders SQL to
 * a string proves the string; only Postgres proves the query.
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
  users,
  workspaces,
} from '@sprintwire/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Context } from '../context.js';
import { createCallerFactory } from '../trpc.js';
import { searchRouter } from './search.js';

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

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
      'SKIPPED: packages/api/src/routers/search.integration.test.ts needs a real Postgres.',
      `  reason: ${unreachable}`,
      '',
      '  The pgvector query was NOT run by this suite.',
      '',
    ].join('\n'),
  );
}

/** Unit vectors far enough apart to be ordered unambiguously. */
function vector(index: number): number[] {
  const values = Array<number>(1536).fill(0);
  values[index] = 1;
  return values;
}

describe.skipIf(unreachable !== null)('search.semantic, against pgvector', () => {
  // biome-ignore lint/style/noNonNullAssertion: describe.skipIf guarantees this ran only when set.
  const url = DATABASE_URL!;
  let db: Database;

  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  const userId = randomUUID();
  const projectId = randomUUID();
  const suffix = randomUUID().slice(0, 8);

  const near = randomUUID();
  const far = randomUUID();
  const unindexed = randomUUID();

  function caller() {
    return createCallerFactory(searchRouter)({
      db,
      session: { userId, email: `s-${suffix}@example.com` },
      actor: { kind: 'human', userId },
      request: {},
      observed: {},
    } satisfies Context);
  }

  beforeAll(async () => {
    db = createDb(url);
    await db.insert(organizations).values({ id: organizationId, name: 'T', slug: `t-${suffix}` });
    await db.insert(users).values({ id: userId, name: 'Ada', email: `ada-${suffix}@example.com` });
    await db
      .insert(workspaces)
      .values({ id: workspaceId, organizationId, name: 'Acme', slug: `acme-${suffix}` });

    // Raw, and only the NOT NULL columns — the same shape `rls.test.ts` uses,
    // so this fixture does not have to track every column the schema grows.
    await db.execute(
      `insert into members (workspace_id, user_id, role) values ('${workspaceId}', '${userId}', 'admin')`,
    );
    await db.execute(
      `insert into projects (id, workspace_id, name, key) values ('${projectId}', '${workspaceId}', 'Platform', 'PLT')`,
    );

    const rows: Array<[string, string, number, string, string | null]> = [
      [near, 'Sign-in keeps timing out', 1, 'near', `[${vector(0).join(',')}]`],
      [far, 'Rename the marketing site', 2, 'far', `[${vector(900).join(',')}]`],
      [unindexed, 'Never embedded', 3, 'none', null],
    ];

    for (const [id, title, sequence, , embedding] of rows) {
      await db.execute(
        `insert into work_items (id, workspace_id, project_id, sequence, title, embedding)
         values ('${id}', '${workspaceId}', '${projectId}', ${sequence}, '${title}', ${
           embedding ? `'${embedding}'::vector` : 'null'
         })`,
      );
    }
  }, 60_000);

  afterAll(async () => {
    if (!db) return;
    await db.delete(organizations).where(eq(organizations.id, organizationId));
    await db.delete(users).where(eq(users.id, userId));
    await closeDb(db);
  }, 60_000);

  it('runs at all, which is the point of running it here', async () => {
    const hits = await caller().semantic({ workspaceId, embedding: vector(0) });
    expect(hits.length).toBeGreaterThan(0);
  });

  it('puts the nearer row first', async () => {
    // With `rank` as a distance rather than a similarity this passes the SQL
    // and still sorts backwards once the palette merges it with the keyword
    // arm, where higher is better.
    const hits = await caller().semantic({
      workspaceId,
      embedding: vector(0),
      maxDistance: 2,
      kinds: ['work_item'],
    });

    expect(hits[0]?.id).toBe(near);
    expect(hits.map((hit) => hit.id)).toContain(far);
    expect(hits[0]?.rank).toBeGreaterThan(hits[1]?.rank ?? 1);
  });

  it('leaves out a row that is merely the nearest one', async () => {
    // A vector search always returns neighbours, however far away. Without the
    // cutoff every question has twenty confident answers, which is the
    // hallucination §7 exists to prevent.
    const hits = await caller().semantic({
      workspaceId,
      embedding: vector(0),
      maxDistance: 0.65,
      kinds: ['work_item'],
    });

    expect(hits.map((hit) => hit.id)).toEqual([near]);
  });

  it('ignores rows that have never been embedded', async () => {
    const hits = await caller().semantic({
      workspaceId,
      embedding: vector(0),
      maxDistance: 2,
      kinds: ['work_item'],
    });
    expect(hits.map((hit) => hit.id)).not.toContain(unindexed);
  });

  it('refuses a vector of the wrong width before Postgres has to', async () => {
    await expect(caller().semantic({ workspaceId, embedding: [0.1, 0.2] })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
  });
});
