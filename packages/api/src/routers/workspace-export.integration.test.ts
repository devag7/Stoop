/**
 * "Download a copy" against real Postgres.
 *
 * The fake database proves what the export asks for; this proves the SQL it
 * hands Postgres actually means that: the raw `exists` filters on files, and
 * the millisecond page key, which must neither skip nor repeat a message when
 * a page ends inside one millisecond (Postgres keeps microseconds).
 *
 * SKIPS loudly with no database. It does not pass.
 */

import { randomUUID } from 'node:crypto';

import { type Database, closeDb, createDb, eq, organizations, users } from '@stoop/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Context } from '../context.js';
import { createCallerFactory } from '../trpc.js';
import { EXPORT_PAGE_SIZE } from './workspace-export.js';
import { workspaceRouter } from './workspace.js';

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
      'SKIPPED: packages/api/src/routers/workspace-export.integration.test.ts needs a real Postgres.',
      `  reason: ${unreachable}`,
      '',
      '  The workspace export’s paging and file filters were NOT checked.',
      '',
    ].join('\n'),
  );
}

describe.skipIf(unreachable !== null)('workspace export against Postgres', () => {
  // biome-ignore lint/style/noNonNullAssertion: describe.skipIf guarantees this ran only when set.
  const url = DATABASE_URL!;
  let db: Database;

  const suffix = randomUUID().slice(0, 8);
  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  const me = randomUUID();
  const general = randomUUID();
  const secret = randomUUID();
  const ids = {
    root: randomUUID(),
    reply: randomUUID(),
    deleted: randomUUID(),
    secretMessage: randomUUID(),
    doc: randomUUID(),
    deletedDoc: randomUUID(),
  };
  /** More than a page, all inside a few milliseconds, so a page ends mid-millisecond. */
  const bulk = EXPORT_PAGE_SIZE + 2;

  function caller() {
    return createCallerFactory(workspaceRouter)({
      db,
      session: { userId: me, email: `me-${suffix}@example.com` },
      actor: { kind: 'human', userId: me },
      request: {},
      observed: {},
    } satisfies Context);
  }

  async function threadOf(channelId: string): Promise<string> {
    const [thread] = await db.execute<{ id: string }>(
      `select id from threads where owner_channel_id = '${channelId}'`,
    );
    if (!thread) throw new Error('channel has no thread');
    return thread.id;
  }

  beforeAll(async () => {
    db = createDb(url);
    await db.execute(
      `insert into organizations (id, name, slug) values ('${organizationId}', 'T', 'ex-${suffix}')`,
    );
    await db.execute(
      `insert into users (id, name, email) values ('${me}', 'Grace Hopper', 'ex-${suffix}@example.com')`,
    );
    await db.execute(
      `insert into workspaces (id, organization_id, name, slug) values ('${workspaceId}', '${organizationId}', 'W', 'ex-${suffix}')`,
    );
    await db.execute(
      `insert into members (workspace_id, user_id, role) values ('${workspaceId}', '${me}', 'owner')`,
    );
    for (const [id, type, name] of [
      [general, 'public', 'general'],
      [secret, 'private', 'founders'],
    ] as const) {
      await db.execute(
        `insert into channels (id, workspace_id, type, name, slug) values ('${id}', '${workspaceId}', '${type}', '${name}', '${name}')`,
      );
      await db.execute(
        `insert into threads (workspace_id, owner_type, owner_channel_id) values ('${workspaceId}', 'channel', '${id}')`,
      );
    }
    // The owner is even a member of the private channel; it still stays out.
    await db.execute(
      `insert into channel_members (workspace_id, channel_id, user_id) values ('${workspaceId}', '${secret}', '${me}')`,
    );

    const main = await threadOf(general);
    await db.execute(
      `insert into messages (id, workspace_id, thread_id, channel_id, author_id, body, created_at)
       values ('${ids.root}', '${workspaceId}', '${main}', '${general}', '${me}', 'root', '2026-02-01T00:00:00Z')`,
    );
    const [replies] = await db.execute<{ id: string }>(
      `insert into threads (workspace_id, owner_type, owner_message_id)
       values ('${workspaceId}', 'message', '${ids.root}') returning id`,
    );
    await db.execute(
      `insert into messages (id, workspace_id, thread_id, channel_id, author_id, body, created_at)
       values ('${ids.reply}', '${workspaceId}', '${replies?.id}', '${general}', '${me}', 'reply', '2026-02-01T00:00:01Z')`,
    );
    await db.execute(
      `insert into messages (id, workspace_id, thread_id, channel_id, author_id, body, deleted_at)
       values ('${ids.deleted}', '${workspaceId}', '${main}', '${general}', '${me}', 'gone', now())`,
    );
    await db.execute(
      `insert into messages (id, workspace_id, thread_id, channel_id, author_id, body)
       values ('${ids.secretMessage}', '${workspaceId}', '${await threadOf(secret)}', '${secret}', '${me}', 'the price')`,
    );
    await db.execute(
      `insert into messages (workspace_id, thread_id, channel_id, author_id, body, created_at)
       select '${workspaceId}', '${main}', '${general}', '${me}', 'bulk ' || n,
              '2026-01-01T00:00:00.123Z'::timestamptz + n * interval '1 microsecond'
       from generate_series(1, ${bulk}) as n`,
    );

    await db.execute(
      `insert into documents (id, workspace_id, title, plaintext) values ('${ids.doc}', '${workspaceId}', 'Plan', 'Ship it')`,
    );
    await db.execute(
      `insert into documents (id, workspace_id, title, deleted_at) values ('${ids.deletedDoc}', '${workspaceId}', 'Old', now())`,
    );
    for (const [entityType, entityId, name, deleted] of [
      ['message', ids.root, 'kept.png', false],
      ['message', ids.secretMessage, 'secret.png', false],
      ['message', ids.root, 'deleted.png', true],
      ['document', ids.doc, 'doc.pdf', false],
      ['document', ids.deletedDoc, 'old.pdf', false],
    ] as const) {
      await db.execute(
        `insert into attachments (workspace_id, entity_type, entity_id, storage_key, storage_bucket, file_name, mime_type, size_bytes, deleted_at)
         values ('${workspaceId}', '${entityType}', '${entityId}', 'k/${name}', 'b', '${name}', 'application/octet-stream', 1, ${deleted ? 'now()' : 'null'})`,
      );
    }
  }, 60_000);

  afterAll(async () => {
    if (!db) return;
    await db.delete(organizations).where(eq(organizations.id, organizationId));
    await db.delete(users).where(eq(users.id, me));
    await closeDb(db);
  }, 60_000);

  it('lists public channels, live documents and only the files on them', async () => {
    const data = await caller().exportData({ workspaceId });

    expect(data.workspace.slug).toBe(`ex-${suffix}`);
    expect(data.members).toEqual([
      expect.objectContaining({ userId: me, displayName: 'Grace Hopper', role: 'owner' }),
    ]);
    expect(data.channels.map((channel) => channel.name)).toEqual(['general']);
    expect(data.documents.map((doc) => doc.title)).toEqual(['Plan']);
    expect(data.documents[0]?.content).toBe('Ship it');
    expect(data.attachments.map((file) => file.fileName).sort()).toEqual(['doc.pdf', 'kept.png']);
  });

  it('pages through every public message once, across a page ending mid-millisecond', async () => {
    const seen: string[] = [];
    let cursor: { at: string; id: string } | undefined;
    let pages = 0;

    do {
      const page = await caller().exportMessages({ workspaceId, cursor });
      seen.push(...page.messages.map((message) => message.id));
      cursor = page.nextCursor ?? undefined;
      pages += 1;
    } while (cursor && pages < 10);

    expect(pages).toBe(2);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toHaveLength(bulk + 2);
    expect(seen).not.toContain(ids.deleted);
    expect(seen).not.toContain(ids.secretMessage);
  });

  it('names a reply’s parent and the author', async () => {
    const page = await caller().exportMessages({ workspaceId });
    const reply = page.messages.find((message) => message.id === ids.reply);
    const root = page.messages.find((message) => message.id === ids.root);

    expect(reply).toMatchObject({ threadParentId: ids.root, authorName: 'Grace Hopper' });
    expect(root?.threadParentId).toBeNull();
  });
});
