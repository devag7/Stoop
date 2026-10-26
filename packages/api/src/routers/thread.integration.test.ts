/**
 * "Threads" — which conversations am I part of — against real Postgres.
 *
 * The rules are all in one query: started it or replied to it, newest activity
 * first, and never a thread in a private channel the caller is not in. The last
 * one is the one that matters: a thread you once replied to in a channel you
 * have since been removed from must not keep listing what people say there.
 *
 * SKIPS loudly with no database. It does not pass.
 */

import { randomUUID } from 'node:crypto';

import { type Database, closeDb, createDb, eq, organizations, users } from '@sprintwire/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Context } from '../context.js';
import { createCallerFactory } from '../trpc.js';
import { threadRouter } from './thread.js';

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
      'SKIPPED: packages/api/src/routers/thread.integration.test.ts needs a real Postgres.',
      `  reason: ${unreachable}`,
      '',
      '  The Threads query was NOT run, and neither was its private-channel rule.',
      '',
    ].join('\n'),
  );
}

describe.skipIf(unreachable !== null)('thread.mine', () => {
  // biome-ignore lint/style/noNonNullAssertion: describe.skipIf guarantees this ran only when set.
  const url = DATABASE_URL!;
  let db: Database;

  const suffix = randomUUID().slice(0, 8);
  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  const me = randomUUID();
  const ada = randomUUID();
  const engineering = randomUUID();
  const secret = randomUUID();

  const roots = {
    iStarted: randomUUID(),
    iRepliedTo: randomUUID(),
    notMine: randomUUID(),
    inSecret: randomUUID(),
    noReplies: randomUUID(),
  };

  function caller() {
    return createCallerFactory(threadRouter)({
      db,
      session: { userId: me, email: `me-${suffix}@example.com` },
      actor: { kind: 'human', userId: me },
      request: {},
      observed: {},
    } satisfies Context);
  }

  async function channelThread(channelId: string): Promise<string> {
    const [row] = await db.execute<{ id: string }>(
      `select id from threads where owner_channel_id = '${channelId}'`,
    );
    return row?.id ?? '';
  }

  async function root(id: string, channelId: string, authorId: string, body: string, at: string) {
    await db.execute(
      `insert into messages (id, workspace_id, thread_id, channel_id, author_id, body, reply_count, created_at)
       values ('${id}', '${workspaceId}', '${await channelThread(channelId)}', '${channelId}', '${authorId}', '${body}', 0, '${at}')`,
    );
  }

  async function reply(
    rootId: string,
    channelId: string,
    authorId: string,
    body: string,
    at: string,
  ) {
    let [thread] = await db.execute<{ id: string }>(
      `select id from threads where owner_message_id = '${rootId}'`,
    );
    if (!thread) {
      [thread] = await db.execute<{ id: string }>(
        `insert into threads (workspace_id, owner_type, owner_message_id) values ('${workspaceId}', 'message', '${rootId}') returning id`,
      );
    }
    await db.execute(
      `insert into messages (workspace_id, thread_id, channel_id, author_id, body, created_at)
       values ('${workspaceId}', '${thread?.id}', '${channelId}', '${authorId}', '${body}', '${at}')`,
    );
    await db.execute(`update messages set reply_count = reply_count + 1 where id = '${rootId}'`);
  }

  beforeAll(async () => {
    db = createDb(url);
    await db.execute(
      `insert into organizations (id, name, slug) values ('${organizationId}', 'T', 'th-${suffix}')`,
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
      [secret, 'private', 'founders', 'founders'],
    ] as const) {
      await db.execute(
        `insert into channels (id, workspace_id, type, name, slug) values ('${id}', '${workspaceId}', '${type}', '${name}', '${slug}')`,
      );
      await db.execute(
        `insert into threads (workspace_id, owner_type, owner_channel_id) values ('${workspaceId}', 'channel', '${id}')`,
      );
    }

    await root(roots.iStarted, engineering, me, 'I started this thread', '2026-09-10T09:00:00Z');
    await reply(roots.iStarted, engineering, ada, 'ada replies to mine', '2026-09-10T10:00:00Z');

    await root(roots.iRepliedTo, engineering, ada, 'ada started this one', '2026-09-11T09:00:00Z');
    await reply(roots.iRepliedTo, engineering, me, 'I joined in', '2026-09-11T10:00:00Z');
    await reply(
      roots.iRepliedTo,
      engineering,
      ada,
      'ada again, most recently',
      '2026-09-12T10:00:00Z',
    );

    await root(roots.notMine, engineering, ada, 'a thread I never touched', '2026-09-13T09:00:00Z');
    await reply(roots.notMine, engineering, ada, 'ada talks to herself', '2026-09-13T10:00:00Z');

    await root(roots.noReplies, engineering, me, 'nobody answered this', '2026-09-14T09:00:00Z');

    // A private channel the caller is NOT in, in which they once wrote something.
    await root(roots.inSecret, secret, ada, 'a secret thread', '2026-09-15T09:00:00Z');
    await reply(roots.inSecret, secret, me, 'I used to be in here', '2026-09-15T10:00:00Z');
  }, 60_000);

  afterAll(async () => {
    if (!db) return;
    await db.delete(organizations).where(eq(organizations.id, organizationId));
    await db.delete(users).where(eq(users.id, me));
    await db.delete(users).where(eq(users.id, ada));
    await closeDb(db);
  }, 60_000);

  it('lists threads I started and threads I replied to, newest activity first', async () => {
    const { threads } = await caller().mine({ workspaceId });
    expect(threads.map((thread) => thread.rootId)).toEqual([roots.iRepliedTo, roots.iStarted]);
  });

  it('leaves out a thread I have nothing to do with', async () => {
    const { threads } = await caller().mine({ workspaceId });
    expect(threads.map((thread) => thread.rootId)).not.toContain(roots.notMine);
  });

  it('leaves out a message that has no replies, so is not a thread', async () => {
    const { threads } = await caller().mine({ workspaceId });
    expect(threads.map((thread) => thread.rootId)).not.toContain(roots.noReplies);
  });

  it('never lists a thread in a private channel I am not in', async () => {
    const { threads } = await caller().mine({ workspaceId });
    expect(threads.map((thread) => thread.rootId)).not.toContain(roots.inSecret);
  });

  it('says how many replies there are and who wrote the last one', async () => {
    const { threads } = await caller().mine({ workspaceId });
    const joined = threads.find((thread) => thread.rootId === roots.iRepliedTo);
    expect(joined).toMatchObject({
      replyCount: 2,
      authorName: 'Ada Lovelace',
      lastReplyAuthor: 'Ada Lovelace',
      channelName: 'engineering',
    });
    expect(joined?.lastReplyAt.toISOString()).toBe('2026-09-12T10:00:00.000Z');
  });
});
