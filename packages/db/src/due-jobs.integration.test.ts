/**
 * The timer's claims — reminders coming due, scheduled messages going out — as
 * the app role, under row-level security.
 *
 * Both tables are FORCE'd, so an unscoped read by the app role returns nothing:
 * the claim functions (migration 0002) are the only way to ask "what is due,
 * anywhere?". What is checked here is what the timer relies on and cannot
 * check for itself: each row is handed out once, a crashed claim comes back,
 * a finished or cancelled row is left alone, and one query spans workspaces.
 *
 * SKIPS loudly with no database. It does not pass.
 */

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type Database, closeDb, createDb } from './client.js';
import { runMigrations } from './migrate.js';

const ADMIN_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

const APP_ROLE = 'stoop_due_test';
const APP_PASSWORD = 'due-test-only';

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

const unreachable = await probe(ADMIN_URL);

if (unreachable) {
  console.warn(
    [
      '',
      'SKIPPED: packages/db/src/due-jobs.integration.test.ts needs a real Postgres.',
      `  reason: ${unreachable}`,
      '',
      '  Delivering reminders and sending scheduled messages was NOT verified against row-level security.',
      '',
    ].join('\n'),
  );
}

describe.skipIf(unreachable !== null)('the reminder and scheduled-message claims', () => {
  // biome-ignore lint/style/noNonNullAssertion: describe.skipIf guarantees this ran only when set.
  const adminUrl = ADMIN_URL!;
  let admin: Database;
  let asAppRole: Database;

  const suffix = randomUUID().slice(0, 8);
  const organizationId = randomUUID();
  const userId = randomUUID();
  const workspaceA = randomUUID();
  const workspaceB = randomUUID();
  const channelA = randomUUID();

  const minutesFrom = (at: Date, minutes: number) => new Date(at.getTime() + minutes * 60_000);

  /** Documents have no foreign key, so a saved document is the smallest saved item. */
  async function saveWithReminder(workspaceId: string, remindAt: Date | null): Promise<string> {
    const id = randomUUID();
    await admin.execute(
      `insert into saved_items (id, workspace_id, user_id, document_id, remind_at)
       values ('${id}', '${workspaceId}', '${userId}', '${randomUUID()}',
               ${remindAt ? `'${remindAt.toISOString()}'` : 'null'})`,
    );
    return id;
  }

  async function schedule(sendAt: Date, workspaceId = workspaceA): Promise<string> {
    const id = randomUUID();
    await admin.execute(
      `insert into scheduled_messages (id, workspace_id, author_id, channel_id, body, send_at)
       values ('${id}', '${workspaceId}', '${userId}', '${channelA}', 'later', '${sendAt.toISOString()}')`,
    );
    return id;
  }

  const claimReminders = (at: Date, limit = 50) =>
    asAppRole.execute<{ id: string }>(
      `select id from public.stoop_claim_due_reminders('${at.toISOString()}'::timestamptz, ${limit})`,
    );

  const claimScheduled = (at: Date, lease = '5 minutes', limit = 50) =>
    asAppRole.execute<{ id: string; attempts: number }>(
      `select id, attempts from public.stoop_claim_due_scheduled_messages('${at.toISOString()}'::timestamptz, interval '${lease}', ${limit})`,
    );

  const scheduledRow = async (id: string) => {
    const [row] = await admin.execute<{
      status: string;
      attempts: number;
      error: string | null;
      sent_message_id: string | null;
    }>(
      `select status, attempts, error, sent_message_id from scheduled_messages where id = '${id}'`,
    );
    return row;
  };

  beforeAll(async () => {
    // Its own migration run rather than relying on another file's: on a fresh
    // database the files run in parallel, and this one used to reach the
    // tables before `rls.test.ts` had created them. The runner takes an
    // advisory lock, so concurrent runs are safe.
    await runMigrations(process.env.TEST_MIGRATION_DATABASE_URL ?? adminUrl);
    admin = createDb(adminUrl);
    await admin.execute(`drop role if exists ${APP_ROLE}`);
    await admin.execute(
      `create role ${APP_ROLE} login password '${APP_PASSWORD}' nobypassrls in role stoop_app`,
    );

    await admin.execute(
      `insert into organizations (id, name, slug) values ('${organizationId}', 'T', 't-${suffix}')`,
    );
    await admin.execute(
      `insert into users (id, name, email) values ('${userId}', 'Ada', 'ada-due-${suffix}@example.com')`,
    );
    for (const [id, slug] of [
      [workspaceA, `a-${suffix}`],
      [workspaceB, `b-${suffix}`],
    ]) {
      await admin.execute(
        `insert into workspaces (id, organization_id, name, slug) values ('${id}', '${organizationId}', 'W', '${slug}')`,
      );
    }
    await admin.execute(
      `insert into channels (id, workspace_id, type, name, slug) values ('${channelA}', '${workspaceA}', 'public', 'general', 'general-${suffix}')`,
    );

    const url = new URL(adminUrl);
    url.username = APP_ROLE;
    url.password = APP_PASSWORD;
    asAppRole = createDb(url.toString());
  }, 60_000);

  afterAll(async () => {
    if (asAppRole) await closeDb(asAppRole);
    if (!admin) return;
    await admin.execute(`delete from organizations where id = '${organizationId}'`);
    await admin.execute(`delete from users where id = '${userId}'`);
    await admin.execute(`drop role if exists ${APP_ROLE}`);
    await closeDb(admin);
  }, 60_000);

  it('is genuinely subject to the policies it is tested against', async () => {
    const [role] = await asAppRole.execute<{ rolsuper: boolean; rolbypassrls: boolean }>(
      'select rolsuper, rolbypassrls from pg_roles where rolname = current_user',
    );
    expect(role?.rolsuper).toBe(false);
    expect(role?.rolbypassrls).toBe(false);

    // The condition the functions exist for: with no scope set, the tables read as empty.
    await schedule(new Date());
    expect(await asAppRole.execute('select id from scheduled_messages')).toHaveLength(0);
    await saveWithReminder(workspaceA, new Date());
    expect(await asAppRole.execute('select id from saved_items')).toHaveLength(0);
  });

  describe('reminders', () => {
    it('claims what is due across every workspace at once, which no tenant could', async () => {
      const at = new Date();
      const a = await saveWithReminder(workspaceA, minutesFrom(at, -1));
      const b = await saveWithReminder(workspaceB, minutesFrom(at, -1));

      const ids = (await claimReminders(at)).map((row) => row.id);
      expect(ids).toContain(a);
      expect(ids).toContain(b);
    });

    it('hands each reminder out once, however many times it is asked', async () => {
      const at = new Date();
      const id = await saveWithReminder(workspaceA, minutesFrom(at, -1));

      expect((await claimReminders(at)).map((row) => row.id)).toContain(id);
      expect((await claimReminders(at)).map((row) => row.id)).not.toContain(id);

      const [row] = await admin.execute<{ reminded_at: Date | null }>(
        `select reminded_at from saved_items where id = '${id}'`,
      );
      expect(row?.reminded_at).not.toBeNull();
    });

    it('leaves alone one that is not due, has no time, or is already done', async () => {
      const at = new Date();
      const future = await saveWithReminder(workspaceA, minutesFrom(at, 30));
      const none = await saveWithReminder(workspaceA, null);
      const done = await saveWithReminder(workspaceA, minutesFrom(at, -5));
      await admin.execute(`update saved_items set completed_at = now() where id = '${done}'`);

      const ids = (await claimReminders(at)).map((row) => row.id);
      expect(ids).not.toContain(future);
      expect(ids).not.toContain(none);
      expect(ids).not.toContain(done);
    });

    it('comes round again once the reminder is re-armed with a new time', async () => {
      const at = new Date();
      const id = await saveWithReminder(workspaceA, minutesFrom(at, -1));
      await claimReminders(at);

      // What `saved.add` does when a new `remindAt` is set.
      await admin.execute(
        `update saved_items set remind_at = '${minutesFrom(at, -1).toISOString()}', reminded_at = null where id = '${id}'`,
      );
      expect((await claimReminders(at)).map((row) => row.id)).toContain(id);
    });

    it('honours the batch limit', async () => {
      const at = new Date();
      for (let index = 0; index < 3; index++)
        await saveWithReminder(workspaceA, minutesFrom(at, -1));
      expect(await claimReminders(at, 2)).toHaveLength(2);
    });
  });

  describe('scheduled messages', () => {
    it('claims one that is due, marks it sending, and counts the attempt', async () => {
      const at = new Date();
      const id = await schedule(minutesFrom(at, -1));

      const claimed = (await claimScheduled(at)).find((row) => row.id === id);
      expect(claimed?.attempts).toBe(1);
      expect((await scheduledRow(id))?.status).toBe('sending');
    });

    it('does not claim one that is not due yet', async () => {
      const at = new Date();
      const id = await schedule(minutesFrom(at, 60));
      expect((await claimScheduled(at)).map((row) => row.id)).not.toContain(id);
    });

    it('hands each out once while its lease is held', async () => {
      const at = new Date();
      const id = await schedule(minutesFrom(at, -1));
      expect((await claimScheduled(at)).map((row) => row.id)).toContain(id);
      expect((await claimScheduled(minutesFrom(at, 1))).map((row) => row.id)).not.toContain(id);
    });

    it('honours the batch limit, even when several are due at the same instant', async () => {
      // Same timestamp on purpose: with ties, a subquery the planner re-runs
      // could pick different rows each time (migration 0004).
      const at = new Date();
      const due = minutesFrom(at, -1);
      for (let index = 0; index < 3; index++) await schedule(due);
      expect(await claimScheduled(at, '5 minutes', 2)).toHaveLength(2);
    });

    it('takes back one whose process died, once the lease has expired', async () => {
      const at = new Date();
      const id = await schedule(minutesFrom(at, -1));
      await claimScheduled(at);

      // Not before the lease is up…
      expect((await claimScheduled(minutesFrom(at, 4))).map((row) => row.id)).not.toContain(id);
      // …and after it, with the attempt counted so the server can give up.
      const again = (await claimScheduled(minutesFrom(at, 6))).find((row) => row.id === id);
      expect(again?.attempts).toBe(2);
    });

    it('finishes a sending row, and only a sending row', async () => {
      const at = new Date();
      const sent = await schedule(minutesFrom(at, -1));
      await claimScheduled(at);
      const messageId = randomUUID();
      await asAppRole.execute(
        `select public.stoop_finish_scheduled_message('${sent}'::uuid, 'sent'::public.scheduled_message_status, '${messageId}'::uuid, null)`,
      );
      expect(await scheduledRow(sent)).toMatchObject({
        status: 'sent',
        sent_message_id: messageId,
      });

      // A row the author cancelled in the instant before the worker finished is not overwritten.
      const cancelled = await schedule(minutesFrom(at, -1));
      await admin.execute(
        `update scheduled_messages set status = 'cancelled' where id = '${cancelled}'`,
      );
      await asAppRole.execute(
        `select public.stoop_finish_scheduled_message('${cancelled}'::uuid, 'sent'::public.scheduled_message_status, null, null)`,
      );
      expect((await scheduledRow(cancelled))?.status).toBe('cancelled');
    });

    it('records a failure in words, on the row', async () => {
      const at = new Date();
      const id = await schedule(minutesFrom(at, -1));
      await claimScheduled(at);
      await asAppRole.execute(
        `select public.stoop_finish_scheduled_message('${id}'::uuid, 'failed'::public.scheduled_message_status, null, 'The channel is archived.')`,
      );
      expect(await scheduledRow(id)).toMatchObject({
        status: 'failed',
        error: 'The channel is archived.',
      });
    });

    it('never claims a cancelled or finished row', async () => {
      const at = new Date();
      const cancelled = await schedule(minutesFrom(at, -1));
      await admin.execute(
        `update scheduled_messages set status = 'cancelled' where id = '${cancelled}'`,
      );
      expect((await claimScheduled(at)).map((row) => row.id)).not.toContain(cancelled);
    });
  });
});
