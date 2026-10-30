/**
 * #general and the default channels, as the app role, under row-level security.
 *
 * The helpers write tenant rows for a workspace the caller's transaction may
 * not be scoped to — the second workspace created from inside the first — so
 * they set the scope themselves and put the old one back. Both halves of that
 * are only provable against FORCE'd policies with a role that cannot bypass
 * them: a superuser connection would pass every assertion here vacuously.
 *
 * SKIPS loudly with no database. It does not pass.
 */

import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type Database, closeDb, createDb } from './client.js';
import { GENERAL_CHANNEL, createGeneralChannel, joinDefaultChannels } from './default-channels.js';
import { runMigrations } from './migrate.js';
import { currentWorkspaceScope, withWorkspaceScope } from './scoped.js';

const ADMIN_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

const APP_ROLE = 'stoop_general_test';
const APP_PASSWORD = 'general-test-only';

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
      'SKIPPED: packages/db/src/default-channels.integration.test.ts needs a real Postgres.',
      `  reason: ${unreachable}`,
      '',
      '  Creating #general and joining default channels was NOT verified against row-level security.',
      '',
    ].join('\n'),
  );
}

describe.skipIf(unreachable !== null)('#general and default channels', () => {
  // biome-ignore lint/style/noNonNullAssertion: describe.skipIf guarantees this ran only when set.
  const adminUrl = ADMIN_URL!;
  let admin: Database;
  let asAppRole: Database;

  const suffix = randomUUID().slice(0, 8);
  const organizationId = randomUUID();
  const owner = randomUUID();
  const newcomer = randomUUID();
  const first = randomUUID();
  const second = randomUUID();

  beforeAll(async () => {
    await runMigrations(process.env.TEST_MIGRATION_DATABASE_URL ?? adminUrl);
    admin = createDb(adminUrl);
    await admin.execute(`drop role if exists ${APP_ROLE}`);
    await admin.execute(
      `create role ${APP_ROLE} login password '${APP_PASSWORD}' nobypassrls in role stoop_app`,
    );
    await admin.execute(
      `insert into organizations (id, name, slug) values ('${organizationId}', 'T', 'g-${suffix}')`,
    );
    for (const [id, name] of [
      [owner, 'Grace'],
      [newcomer, 'Ada'],
    ] as const) {
      await admin.execute(
        `insert into users (id, name, email) values ('${id}', '${name}', '${id.slice(0, 8)}-${suffix}@example.com')`,
      );
    }
    for (const [id, slug] of [
      [first, `g1-${suffix}`],
      [second, `g2-${suffix}`],
    ]) {
      await admin.execute(
        `insert into workspaces (id, organization_id, name, slug) values ('${id}', '${organizationId}', 'W', '${slug}')`,
      );
    }

    const url = new URL(adminUrl);
    url.username = APP_ROLE;
    url.password = APP_PASSWORD;
    asAppRole = createDb(url.toString());
  }, 60_000);

  afterAll(async () => {
    if (asAppRole) await closeDb(asAppRole);
    if (!admin) return;
    await admin.execute(`delete from organizations where id = '${organizationId}'`);
    await admin.execute(`delete from users where id in ('${owner}', '${newcomer}')`);
    await admin.execute(`drop role if exists ${APP_ROLE}`);
    await closeDb(admin);
  }, 60_000);

  it('creates #general with its timeline and the creator in it, from another workspace’s scope', async () => {
    // The shape of `workspace.create`: the request is scoped to the workspace
    // the person is in, and the new one is somewhere else.
    const { channelId, scopeAfter } = await withWorkspaceScope(asAppRole, first, async (tx) => {
      const id = await createGeneralChannel(tx, { workspaceId: second, ownerId: owner });
      return { channelId: id, scopeAfter: await currentWorkspaceScope(tx) };
    });

    // The caller's scope survives, so anything it does next lands in the
    // workspace it was working in.
    expect(scopeAfter).toBe(first);

    const [channel] = await admin.execute<{
      name: string;
      is_default: boolean;
      type: string;
      workspace_id: string;
    }>(`select name, is_default, type, workspace_id from channels where id = '${channelId}'`);
    expect(channel).toMatchObject({
      name: GENERAL_CHANNEL.name,
      is_default: true,
      type: 'public',
      workspace_id: second,
    });

    const timelines = await admin.execute(
      `select id from threads where owner_channel_id = '${channelId}'`,
    );
    expect(timelines).toHaveLength(1);

    const [membership] = await admin.execute<{ user_id: string; role: string }>(
      `select user_id, role from channel_members where channel_id = '${channelId}'`,
    );
    expect(membership).toMatchObject({ user_id: owner, role: 'owner' });
  });

  it('puts a new member into every default channel, and nothing else', async () => {
    await withWorkspaceScope(asAppRole, second, (tx) =>
      tx.execute(
        sql`insert into channels (workspace_id, name, slug) values (${second}, 'random', 'random')`,
      ),
    );

    const joined = await withWorkspaceScope(asAppRole, second, (tx) =>
      joinDefaultChannels(tx, { workspaceId: second, userId: newcomer }),
    );
    expect(joined).toBe(1);

    const rows = await admin.execute<{ name: string }>(
      `select c.name from channel_members m join channels c on c.id = m.channel_id
        where m.user_id = '${newcomer}' and m.workspace_id = '${second}'`,
    );
    expect(rows.map((row) => row.name)).toEqual(['general']);
  });

  it('brings back someone who left, rather than failing on the second join', async () => {
    await admin.execute(
      `update channel_members set left_at = now() where user_id = '${newcomer}' and workspace_id = '${second}'`,
    );

    await withWorkspaceScope(asAppRole, second, (tx) =>
      joinDefaultChannels(tx, { workspaceId: second, userId: newcomer }),
    );

    const [row] = await admin.execute<{ left_at: Date | null }>(
      `select left_at from channel_members where user_id = '${newcomer}' and workspace_id = '${second}'`,
    );
    expect(row?.left_at).toBeNull();
  });

  it('cannot be fooled into writing without a scope of its own', async () => {
    // With no scope at all the policies would refuse the insert — which is the
    // proof that the helper, not the caller, is what makes these writes legal.
    await expect(
      asAppRole.transaction((tx) =>
        createGeneralChannel(tx, { workspaceId: first, ownerId: owner }),
      ),
    ).resolves.toEqual(expect.any(String));
    expect(
      await asAppRole.execute(
        sql`select nullif(current_setting('stoop.workspace_id', true), '') as scope`,
      ),
    ).toEqual([{ scope: null }]);
  });
});
