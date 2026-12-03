/**
 * Thread summaries against real Postgres.
 *
 * `message.list` returns, for every root message on the page that has replies,
 * who replied (most recent first) and when the last reply was. That is a
 * grouped join over threads and messages under row-level security, which a fake
 * database cannot vouch for: the grouping, the ordering, and that a deleted
 * reply neither counts as a participant nor moves "last reply".
 *
 * SKIPS loudly with no database. It does not pass.
 */

import { randomUUID } from 'node:crypto';

import { type Database, closeDb, createDb, eq, organizations, users } from '@stoop/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Context } from '../context.js';
import { createCallerFactory } from '../trpc.js';
import { messageRouter } from './message.js';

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
      'SKIPPED: packages/api/src/routers/message-threads.integration.test.ts needs a real Postgres.',
      `  reason: ${unreachable}`,
      '',
      '  Thread summaries (reply avatars, last reply time) were NOT checked.',
      '',
    ].join('\n'),
  );
}

describe.skipIf(unreachable !== null)('message.list thread summaries', () => {
  // biome-ignore lint/style/noNonNullAssertion: describe.skipIf guarantees this ran only when set.
  const url = DATABASE_URL!;
  let db: Database;

  const suffix = randomUUID().slice(0, 8);
  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  const [me, ada, grace] = [randomUUID(), randomUUID(), randomUUID()];
  const channelId = randomUUID();
  const root = randomUUID();
  const quiet = randomUUID();

  function caller() {
    return createCallerFactory(messageRouter)({
      db,
      session: { userId: me, email: `me-${suffix}@example.com` },
      actor: { kind: 'human', userId: me },
      request: {},
      observed: {},
    } satisfies Context);
  }

  beforeAll(async () => {
    db = createDb(url);
    await db.execute(
      `insert into organizations (id, name, slug) values ('${organizationId}', 'T', 'mt-${suffix}')`,
    );
    for (const [id, name] of [
      [me, 'Dev Owner'],
      [ada, 'Ada Lovelace'],
      [grace, 'Grace Hopper'],
    ] as const) {
      await db.execute(
        `insert into users (id, name, email) values ('${id}', '${name}', '${id.slice(0, 8)}-${suffix}@example.com')`,
      );
    }
    await db.execute(
      `insert into workspaces (id, organization_id, name, slug) values ('${workspaceId}', '${organizationId}', 'W', 'mt-${suffix}')`,
    );
    await db.execute(
      `insert into members (workspace_id, user_id, role) values ('${workspaceId}', '${me}', 'member'), ('${workspaceId}', '${ada}', 'member'), ('${workspaceId}', '${grace}', 'member')`,
    );
    await db.execute(
      `insert into channels (id, workspace_id, type, name, slug) values ('${channelId}', '${workspaceId}', 'public', 'general', 'general')`,
    );
    const [timeline] = await db.execute<{ id: string }>(
      `insert into threads (workspace_id, owner_type, owner_channel_id) values ('${workspaceId}', 'channel', '${channelId}') returning id`,
    );
    for (const [id, body, minutesAgo, replies] of [
      [root, 'where are the notes?', 60, 3],
      [quiet, 'nobody answers this one', 50, 0],
    ] as const) {
      await db.execute(
        `insert into messages (id, workspace_id, thread_id, channel_id, author_id, body, reply_count, created_at)
         values ('${id}', '${workspaceId}', '${timeline?.id}', '${channelId}', '${me}', '${body}', ${replies}, now() - interval '${minutesAgo} minutes')`,
      );
    }
    const [thread] = await db.execute<{ id: string }>(
      `insert into threads (workspace_id, owner_type, owner_message_id) values ('${workspaceId}', 'message', '${root}') returning id`,
    );
    // Ada replied first, Grace after her, then a reply of Ada's was deleted —
    // the deleted one is the newest of all and must change nothing.
    for (const [author, minutesAgo, deleted] of [
      [ada, 40, false],
      [grace, 30, false],
      [ada, 20, false],
      [me, 10, true],
    ] as const) {
      await db.execute(
        `insert into messages (workspace_id, thread_id, channel_id, author_id, body, created_at, deleted_at)
         values ('${workspaceId}', '${thread?.id}', '${channelId}', '${author}', 'reply', now() - interval '${minutesAgo} minutes', ${deleted ? 'now()' : 'null'})`,
      );
    }
  }, 60_000);

  afterAll(async () => {
    if (!db) return;
    await db.delete(organizations).where(eq(organizations.id, organizationId));
    for (const id of [me, ada, grace]) await db.delete(users).where(eq(users.id, id));
    await closeDb(db);
  }, 60_000);

  it('lists who replied, most recent first, and when the last reply was', async () => {
    const page = await caller().list({ workspaceId, channelId });
    const summary = page.threads.find((entry) => entry.rootMessageId === root);

    // Ada's latest reply (20 min ago) is newer than Grace's (30), so she comes
    // first, and once — she replied twice. The deleted reply by the caller is
    // not a participant.
    expect(summary?.participantIds).toEqual([ada, grace]);
    const minutesAgo = (Date.now() - new Date(summary?.lastReplyAt ?? 0).getTime()) / 60_000;
    expect(minutesAgo).toBeGreaterThan(19);
    expect(minutesAgo).toBeLessThan(21);
  });

  it('says nothing about a message with no replies', async () => {
    const page = await caller().list({ workspaceId, channelId });
    expect(page.threads.map((entry) => entry.rootMessageId)).toEqual([root]);
    expect(page.threads.some((entry) => entry.rootMessageId === quiet)).toBe(false);
  });

  it('counts only the replies still there, so "2 replies" never opens onto one', async () => {
    // Deleting a reply left its root saying "2 replies" over a thread that
    // held one (found live, Dec 3). The root's count is what the link shows;
    // the channel's and thread's own counters stay as they are.
    await db.execute(
      `insert into channel_members (workspace_id, channel_id, user_id) values ('${workspaceId}', '${channelId}', '${me}') on conflict do nothing`,
    );
    const api = caller();
    const asked = await api.send({ workspaceId, channelId, body: 'who has the keys?' });
    const first = await api.send({ workspaceId, replyToMessageId: asked.id, body: 'I do' });
    const second = await api.send({ workspaceId, replyToMessageId: asked.id, body: 'me too' });
    const count = async () => {
      const page = await api.list({ workspaceId, channelId });
      return page.messages.find((message) => message.id === asked.id)?.replyCount;
    };
    expect(await count()).toBe(2);

    await api.remove({ workspaceId, id: second.id });
    expect(await count()).toBe(1);
    await api.remove({ workspaceId, id: first.id });
    expect(await count()).toBe(0);
    const page = await api.list({ workspaceId, channelId });
    expect(page.threads.some((entry) => entry.rootMessageId === asked.id)).toBe(false);

    // Deleting a channel message (not a reply) touches no reply count.
    const other = await api.send({ workspaceId, channelId, body: 'unrelated' });
    await api.remove({ workspaceId, id: other.id });
    expect(await count()).toBe(0);
  });
});
