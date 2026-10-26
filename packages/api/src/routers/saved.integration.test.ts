/**
 * Saved items against real Postgres: saving is not a read grant.
 *
 * What is checked here is the one rule a fake database cannot: a saved message
 * is readable only while its channel is. The case that used to slip through is
 * a *reply*. A reply lives in a thread owned by its root message, so that
 * thread has no `owner_channel_id`; the visibility check was keyed on that
 * column and waved every reply through as "not a channel thread". A reply in a
 * private channel could be saved — and read back — by anyone in the workspace.
 *
 * SKIPS loudly with no database. It does not pass.
 */

import { randomUUID } from 'node:crypto';

import { type Database, closeDb, createDb, eq, organizations, users } from '@sprintwire/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Context } from '../context.js';
import { createCallerFactory } from '../trpc.js';
import { savedRouter } from './saved.js';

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
      'SKIPPED: packages/api/src/routers/saved.integration.test.ts needs a real Postgres.',
      `  reason: ${unreachable}`,
      '',
      '  Saved-message visibility in private channels was NOT checked.',
      '',
    ].join('\n'),
  );
}

describe.skipIf(unreachable !== null)('saved items and private channels', () => {
  // biome-ignore lint/style/noNonNullAssertion: describe.skipIf guarantees this ran only when set.
  const url = DATABASE_URL!;
  let db: Database;

  const suffix = randomUUID().slice(0, 8);
  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  const me = randomUUID();
  const ada = randomUUID();
  const general = randomUUID();
  const secret = randomUUID();

  const ids = {
    publicRoot: randomUUID(),
    publicReply: randomUUID(),
    secretRoot: randomUUID(),
    secretReply: randomUUID(),
  };

  function caller() {
    return createCallerFactory(savedRouter)({
      db,
      session: { userId: me, email: `me-${suffix}@example.com` },
      actor: { kind: 'human', userId: me },
      request: {},
      observed: {},
    } satisfies Context);
  }

  async function message(id: string, channelId: string, body: string, replyTo?: string) {
    let threadId: string | undefined;
    if (replyTo) {
      const [thread] = await db.execute<{ id: string }>(
        `insert into threads (workspace_id, owner_type, owner_message_id)
         values ('${workspaceId}', 'message', '${replyTo}') returning id`,
      );
      threadId = thread?.id;
    } else {
      const [thread] = await db.execute<{ id: string }>(
        `select id from threads where owner_channel_id = '${channelId}'`,
      );
      threadId = thread?.id;
    }
    await db.execute(
      `insert into messages (id, workspace_id, thread_id, channel_id, author_id, body)
       values ('${id}', '${workspaceId}', '${threadId}', '${channelId}', '${ada}', '${body}')`,
    );
  }

  beforeAll(async () => {
    db = createDb(url);
    await db.execute(
      `insert into organizations (id, name, slug) values ('${organizationId}', 'T', 'sv-${suffix}')`,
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
      `insert into workspaces (id, organization_id, name, slug) values ('${workspaceId}', '${organizationId}', 'W', 'sv-${suffix}')`,
    );
    await db.execute(
      `insert into members (workspace_id, user_id, role) values ('${workspaceId}', '${me}', 'member'), ('${workspaceId}', '${ada}', 'member')`,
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
    // Ada is in the private channel; the caller is not.
    await db.execute(
      `insert into channel_members (workspace_id, channel_id, user_id) values ('${workspaceId}', '${secret}', '${ada}')`,
    );

    await message(ids.publicRoot, general, 'an open question');
    await message(ids.publicReply, general, 'an open answer', ids.publicRoot);
    await message(ids.secretRoot, secret, 'the acquisition');
    await message(ids.secretReply, secret, 'the price is ten million', ids.secretRoot);
  }, 60_000);

  afterAll(async () => {
    if (!db) return;
    await db.delete(organizations).where(eq(organizations.id, organizationId));
    await db.delete(users).where(eq(users.id, me));
    await db.delete(users).where(eq(users.id, ada));
    await closeDb(db);
  }, 60_000);

  it('saves a reply in a channel the caller can see', async () => {
    await expect(caller().add({ workspaceId, messageId: ids.publicReply })).resolves.toMatchObject({
      messageId: ids.publicReply,
    });
  });

  it('refuses to save a reply in a private channel the caller is not in', async () => {
    await expect(caller().add({ workspaceId, messageId: ids.secretReply })).rejects.toMatchObject({
      cause: { code: 'NOT_FOUND' },
    });
  });

  it('refuses the private channel’s top-level message too', async () => {
    await expect(caller().add({ workspaceId, messageId: ids.secretRoot })).rejects.toMatchObject({
      cause: { code: 'NOT_FOUND' },
    });
  });

  it('does not read back a private reply saved while the caller was still in the channel', async () => {
    // The row survives being removed from a channel; the words must not.
    await db.execute(
      `insert into saved_items (workspace_id, user_id, message_id) values ('${workspaceId}', '${me}', '${ids.secretReply}')`,
    );

    const { items, titles } = await caller().list({ workspaceId });

    expect(items.map((item) => item.messageId)).toContain(ids.secretReply);
    expect(titles[ids.secretReply]).toBeUndefined();
    expect(titles[ids.publicReply]).toBe('an open answer');
  });
});
