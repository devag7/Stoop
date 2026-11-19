/**
 * The hosted job clock against real Postgres, in a database of its own.
 *
 * Its own database because "when is the next thing due" is a question about
 * every workspace at once, and the shared test database holds whatever other
 * suites left behind. What is checked: the clock names the earliest due job by
 * the same rules the claims use (migration 0008), says when a batch came back
 * full, and stays quiet about job families that are switched off.
 *
 * SKIPS loudly with no database. It does not pass.
 */

import { randomUUID } from 'node:crypto';

import { type Database, closeDb, createDb } from '@stoop/db';
import { runMigrations } from '@stoop/db/migrate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { AgentDriver } from './ai/driver.js';
import { createClock } from './clock.js';
import { SCHEDULED_BATCH } from './jobs/scheduled-messages.js';

const ADMIN_URL =
  process.env.TEST_MIGRATION_DATABASE_URL ??
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL;

async function probe(url: string | undefined): Promise<string | null> {
  if (!url) return 'neither TEST_DATABASE_URL nor DATABASE_URL is set';
  let db: Database | undefined;
  try {
    db = createDb(url, { max: 1 });
    await db.execute('select 1');
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    if (db) await closeDb(db);
  }
}

const unreachable = await probe(ADMIN_URL);
if (unreachable) {
  console.warn(
    [
      '',
      'SKIPPED: packages/server-core/src/clock.integration.test.ts needs a real Postgres.',
      `  reason: ${unreachable}`,
      '',
      '  The hosted job clock was NOT checked.',
      '',
    ].join('\n'),
  );
}

const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };
const noAgent = {} as AgentDriver;

describe.skipIf(unreachable !== null)('the hosted job clock', () => {
  const name = `stoop_clock_${randomUUID().slice(0, 8)}`;
  let admin: Database;
  let db: Database;

  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  const author = randomUUID();
  const channelId = randomUUID();
  const threadId = randomUUID();
  const messageId = randomUUID();

  beforeAll(async () => {
    // biome-ignore lint/style/noNonNullAssertion: describe.skipIf guarantees this ran only when set.
    admin = createDb(ADMIN_URL!, { max: 1, poolMode: 'session' });
    await admin.execute(`create database "${name}"`);
    // biome-ignore lint/style/noNonNullAssertion: as above.
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${name}`;
    await runMigrations(url.toString());
    db = createDb(url.toString(), { poolMode: 'session' });

    await db.execute(
      `insert into organizations (id, name, slug) values ('${organizationId}', 'T', 'clock')`,
    );
    await db.execute(
      `insert into users (id, name, email) values ('${author}', 'Ada', 'ada-clock@example.com')`,
    );
    await db.execute(
      `insert into workspaces (id, organization_id, name, slug) values ('${workspaceId}', '${organizationId}', 'W', 'clock')`,
    );
    await db.execute(
      `insert into members (workspace_id, user_id, role) values ('${workspaceId}', '${author}', 'member')`,
    );
    await db.execute(
      `insert into channels (id, workspace_id, type, name, slug) values ('${channelId}', '${workspaceId}', 'public', 'general', 'general')`,
    );
    await db.execute(
      `insert into threads (id, workspace_id, owner_type, owner_channel_id) values ('${threadId}', '${workspaceId}', 'channel', '${channelId}')`,
    );
    await db.execute(
      `insert into messages (id, workspace_id, thread_id, channel_id, author_id, body) values ('${messageId}', '${workspaceId}', '${threadId}', '${channelId}', '${author}', 'call Grace')`,
    );
    await db.execute(
      `insert into channel_members (workspace_id, channel_id, user_id) values ('${workspaceId}', '${channelId}', '${author}')`,
    );
  }, 120_000);

  afterAll(async () => {
    if (db) await closeDb(db);
    if (admin) {
      await admin.execute(`drop database if exists "${name}" with (force)`);
      await closeDb(admin);
    }
  }, 60_000);

  const clock = (jobs = true) =>
    createClock({ db, log: silent, agent: noAgent, jobs, agents: false });

  async function schedule(sendAt: Date, count = 1): Promise<void> {
    for (let i = 0; i < count; i++) {
      await db.execute(
        `insert into scheduled_messages (workspace_id, author_id, channel_id, body, send_at)
         values ('${workspaceId}', '${author}', '${channelId}', 'hello ${i}', '${sendAt.toISOString()}')`,
      );
    }
  }

  it('sleeps when nothing is waiting', async () => {
    expect(await clock().tick(new Date())).toEqual({ nextDueAt: null, more: false });
  });

  it('wakes for the earliest of a scheduled message and a reminder', async () => {
    const now = new Date();
    const message = new Date(now.getTime() + 10 * 60_000);
    const reminder = new Date(now.getTime() + 5 * 60_000);
    await schedule(message);
    expect((await clock().tick(now)).nextDueAt).toBe(message.toISOString());

    await db.execute(
      `insert into saved_items (workspace_id, user_id, message_id, remind_at)
       values ('${workspaceId}', '${author}', '${messageId}', '${reminder.toISOString()}')`,
    );
    expect((await clock().tick(now)).nextDueAt).toBe(reminder.toISOString());
  });

  it('stays quiet about jobs that are switched off', async () => {
    expect((await clock(false).tick(new Date())).nextDueAt).toBeNull();
  });

  it('says to come straight back when a batch was full, and not once it is drained', async () => {
    await schedule(new Date(Date.now() - 60_000), SCHEDULED_BATCH + 1);
    expect((await clock().tick(new Date())).more).toBe(true);
    expect((await clock().tick(new Date())).more).toBe(false);
  });
});
