/**
 * Search modifiers, against real Postgres.
 *
 * The parser is pinned by its own unit tests. What only a database can answer is
 * whether the SQL built from it means what it says: that `in:` narrows by channel,
 * `from:` by author, `has:file` by an attachment that has not been removed, the
 * dates by the day — and, most importantly, that a private channel's messages are
 * still out of reach when a modifier is doing the searching. A filter search with
 * no words is the easiest possible way to read a conversation: "everything Ada
 * said", with nothing to rank and nothing to type.
 *
 * SKIPS loudly with no database. It does not pass.
 */

import { randomUUID } from 'node:crypto';

import { type Database, closeDb, createDb, eq, organizations, users } from '@sprintwire/db';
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
      'SKIPPED: packages/api/src/routers/search-modifiers.integration.test.ts needs a real Postgres.',
      `  reason: ${unreachable}`,
      '',
      '  Search modifiers were NOT run against real SQL, or against a private channel.',
      '',
    ].join('\n'),
  );
}

describe.skipIf(unreachable !== null)('search modifiers', () => {
  // biome-ignore lint/style/noNonNullAssertion: describe.skipIf guarantees this ran only when set.
  const url = DATABASE_URL!;
  let db: Database;

  const suffix = randomUUID().slice(0, 8);
  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  const me = randomUUID();
  const ada = randomUUID();
  const engineering = randomUUID();
  const design = randomUUID();
  const secret = randomUUID();

  const ids = {
    adaEngLink: randomUUID(),
    adaEngPlain: randomUUID(),
    meDesign: randomUUID(),
    adaDesignFile: randomUUID(),
    adaSecret: randomUUID(),
  };

  function caller() {
    return createCallerFactory(searchRouter)({
      db,
      session: { userId: me, email: `me-${suffix}@example.com` },
      actor: { kind: 'human', userId: me },
      request: {},
      observed: {},
    } satisfies Context);
  }

  async function post(id: string, channelId: string, authorId: string, body: string, day: string) {
    const [thread] = await db.execute<{ id: string }>(
      `select id from threads where owner_channel_id = '${channelId}'`,
    );
    await db.execute(
      `insert into messages (id, workspace_id, thread_id, channel_id, author_id, body, created_at)
       values ('${id}', '${workspaceId}', '${thread?.id}', '${channelId}', '${authorId}', '${body}', '${day}T12:00:00Z')`,
    );
  }

  const search = async (q: string) =>
    (await caller().query({ workspaceId, q })).hits.map((hit) => hit.id);

  beforeAll(async () => {
    db = createDb(url);
    await db.execute(
      `insert into organizations (id, name, slug) values ('${organizationId}', 'T', 'sm-${suffix}')`,
    );
    for (const [id, name] of [
      [me, 'Grace Hopper'],
      [ada, 'Ada Lovelace'],
    ] as const) {
      await db.execute(
        `insert into users (id, name, email) values ('${id}', '${name}', '${id.slice(0, 8)}-${suffix}@example.com')`,
      );
    }
    await db.execute(
      `insert into workspaces (id, organization_id, name, slug) values ('${workspaceId}', '${organizationId}', 'W', 'w-${suffix}')`,
    );
    await db.execute(
      `insert into members (workspace_id, user_id, role) values ('${workspaceId}', '${me}', 'admin'), ('${workspaceId}', '${ada}', 'member')`,
    );

    for (const [id, type, name, slug] of [
      [engineering, 'public', 'engineering', 'engineering'],
      [design, 'public', 'design', 'design'],
      [secret, 'private', 'founders', 'founders'],
    ] as const) {
      await db.execute(
        `insert into channels (id, workspace_id, type, name, slug) values ('${id}', '${workspaceId}', '${type}', '${name}', '${slug}')`,
      );
      await db.execute(
        `insert into threads (workspace_id, owner_type, owner_channel_id) values ('${workspaceId}', 'channel', '${id}')`,
      );
    }

    // `me` is in the two public channels, and NOT in the private one.
    await post(
      ids.adaEngLink,
      engineering,
      ada,
      'the deploy notes are at https://example.com/notes',
      '2026-09-10',
    );
    await post(ids.adaEngPlain, engineering, ada, 'the deploy went out cleanly', '2026-09-12');
    await post(ids.meDesign, design, me, 'the deploy of the new palette', '2026-09-14');
    await post(ids.adaDesignFile, design, ada, 'attached the deploy checklist', '2026-09-16');
    await post(ids.adaSecret, secret, ada, 'the deploy is a secret founders matter', '2026-09-18');

    await db.execute(
      `insert into attachments (workspace_id, entity_type, entity_id, storage_key, storage_bucket, file_name, mime_type, size_bytes)
       values ('${workspaceId}', 'message', '${ids.adaDesignFile}', 'k-${suffix}', 'b', 'checklist.pdf', 'application/pdf', 10)`,
    );
  }, 60_000);

  afterAll(async () => {
    if (!db) return;
    await db.delete(organizations).where(eq(organizations.id, organizationId));
    await db.delete(users).where(eq(users.id, me));
    await db.delete(users).where(eq(users.id, ada));
    await closeDb(db);
  }, 60_000);

  it('answers a plain search as it always did', async () => {
    const hits = await search('deploy');
    expect(hits).toEqual(
      expect.arrayContaining([ids.adaEngLink, ids.adaEngPlain, ids.meDesign, ids.adaDesignFile]),
    );
  });

  it('narrows by author', async () => {
    const hits = await search('deploy from:@ada');
    expect(hits).toEqual(
      expect.arrayContaining([ids.adaEngLink, ids.adaEngPlain, ids.adaDesignFile]),
    );
    expect(hits).not.toContain(ids.meDesign);
  });

  it('narrows by channel', async () => {
    const hits = await search('deploy in:#design');
    expect(hits.sort()).toEqual([ids.meDesign, ids.adaDesignFile].sort());
  });

  it('combines modifiers', async () => {
    expect(await search('deploy from:@ada in:#design')).toEqual([ids.adaDesignFile]);
  });

  it('finds messages with a link', async () => {
    expect(await search('has:link')).toEqual([ids.adaEngLink]);
  });

  it('finds messages with a file, and not one whose file was removed', async () => {
    expect(await search('has:file')).toEqual([ids.adaDesignFile]);

    await db.execute(
      `update attachments set deleted_at = now() where entity_id = '${ids.adaDesignFile}'`,
    );
    expect(await search('has:file')).toEqual([]);
    await db.execute(
      `update attachments set deleted_at = null where entity_id = '${ids.adaDesignFile}'`,
    );
  });

  it('bounds by day: after is inclusive of the day, before is exclusive', async () => {
    const between = await search('deploy after:2026-09-12 before:2026-09-16');
    expect(between.sort()).toEqual([ids.adaEngPlain, ids.meDesign].sort());
  });

  it('works with only modifiers, newest first', async () => {
    const hits = await search('from:@ada');
    // Nothing to rank on, so the order is when they were written — and the
    // private channel's message is not among them.
    expect(hits).toEqual([ids.adaDesignFile, ids.adaEngPlain, ids.adaEngLink]);
  });

  it('never reaches into a private channel the caller is not in', async () => {
    expect(await search('deploy')).not.toContain(ids.adaSecret);
    expect(await search('in:#founders')).toEqual([]);
    expect(await search('from:@ada after:2026-09-01')).not.toContain(ids.adaSecret);
  });

  it('makes it a message search: work items are not returned when a modifier is present', async () => {
    const result = await caller().query({ workspaceId, q: 'from:@ada deploy' });
    expect(result.hits.every((hit) => hit.kind === 'message')).toBe(true);
    expect(result.filters).toEqual([{ key: 'from', value: 'ada' }]);
  });

  it('links each hit to the message itself', async () => {
    const { hits } = await caller().query({ workspaceId, q: 'in:#design' });
    expect(hits[0]?.href).toMatch(/\?m=[0-9a-f-]{36}$/);
  });
});
