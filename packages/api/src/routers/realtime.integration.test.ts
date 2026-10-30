/**
 * Tickets for the hosted edge, against real Postgres and real Ed25519 keys.
 *
 * A ticket is what lets a Cloudflare Worker on another host trust a socket
 * without ever seeing the session cookie. What is checked here is who gets
 * one: a signed-in member, for a workspace and a document they can read, and
 * nobody else. The edge's side (verifying it) is pinned in
 * `apps/edge/workerd/smoke.test.ts`; this verifies with the same function.
 *
 * SKIPS loudly with no database. It does not pass.
 */

import { randomUUID } from 'node:crypto';

import { type Database, closeDb, createDb, eq, organizations, users } from '@stoop/db';
import {
  generateTicketKeys,
  importTicketPrivateKey,
  importTicketPublicKey,
  issueTicket,
  verifyTicket,
} from '@stoop/realtime';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Context, TicketIssuer } from '../context.js';
import { createCallerFactory } from '../trpc.js';
import { realtimeRouter } from './realtime.js';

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
      'SKIPPED: packages/api/src/routers/realtime.integration.test.ts needs a real Postgres.',
      `  reason: ${unreachable}`,
      '',
      '  Who may have an edge ticket was NOT checked.',
      '',
    ].join('\n'),
  );
}

describe.skipIf(unreachable !== null)('tickets for the hosted edge', () => {
  // biome-ignore lint/style/noNonNullAssertion: describe.skipIf guarantees this ran only when set.
  const url = DATABASE_URL!;
  let db: Database;
  let issuer: TicketIssuer;
  let publicKey: CryptoKey;

  const suffix = randomUUID().slice(0, 8);
  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  const otherWorkspaceId = randomUUID();
  const me = randomUUID();
  const stranger = randomUUID();
  const doc = randomUUID();
  const deletedDoc = randomUUID();
  const sessionId = randomUUID();

  function caller(overrides: Partial<Context> = {}) {
    return createCallerFactory(realtimeRouter)({
      db,
      session: { userId: me, email: `me-${suffix}@example.com`, sessionId },
      actor: { kind: 'human', userId: me },
      request: {},
      observed: {},
      tickets: issuer,
      ...overrides,
    } satisfies Context);
  }

  beforeAll(async () => {
    db = createDb(url);
    const keys = await generateTicketKeys();
    const privateKey = await importTicketPrivateKey(keys.privateKey);
    publicKey = await importTicketPublicKey(keys.publicKey);
    issuer = {
      async issue(claims) {
        const ticket = await issueTicket(privateKey, claims);
        return { ticket, expiresAt: new Date(Date.now() + 60_000).toISOString() };
      },
    };

    await db.execute(
      `insert into organizations (id, name, slug) values ('${organizationId}', 'T', 'rt-${suffix}')`,
    );
    for (const [id, name] of [
      [me, 'Grace Hopper'],
      [stranger, 'Mallory'],
    ] as const) {
      await db.execute(
        `insert into users (id, name, email) values ('${id}', '${name}', '${id.slice(0, 8)}-${suffix}@example.com')`,
      );
    }
    for (const [id, slug] of [
      [workspaceId, `rt-${suffix}`],
      [otherWorkspaceId, `rt2-${suffix}`],
    ] as const) {
      await db.execute(
        `insert into workspaces (id, organization_id, name, slug) values ('${id}', '${organizationId}', 'W', '${slug}')`,
      );
    }
    await db.execute(
      `insert into members (workspace_id, user_id, role) values ('${workspaceId}', '${me}', 'member'), ('${otherWorkspaceId}', '${stranger}', 'member')`,
    );
    await db.execute(
      `insert into documents (id, workspace_id, title) values ('${doc}', '${workspaceId}', 'Plan')`,
    );
    await db.execute(
      `insert into documents (id, workspace_id, title, deleted_at) values ('${deletedDoc}', '${workspaceId}', 'Gone', now())`,
    );
  }, 60_000);

  afterAll(async () => {
    if (!db) return;
    await db.delete(organizations).where(eq(organizations.id, organizationId));
    await db.delete(users).where(eq(users.id, me));
    await db.delete(users).where(eq(users.id, stranger));
    await closeDb(db);
  }, 60_000);

  it('gives a signed-in member a ticket the edge accepts, for this workspace only', async () => {
    const { ticket, expiresAt } = await caller().ticket({ workspaceId });
    const verified = await verifyTicket(publicKey, ticket, 'realtime');
    expect(verified).toMatchObject({
      ok: true,
      claims: { aud: 'realtime', uid: me, sid: sessionId, ws: workspaceId },
    });
    expect(Date.parse(expiresAt)).toBeGreaterThan(Date.now());
    // Not good for a document room.
    expect((await verifyTicket(publicKey, ticket, 'collab')).ok).toBe(false);
  });

  it('gives a document ticket naming that document', async () => {
    const { ticket } = await caller().collabTicket({ workspaceId, id: doc });
    expect(await verifyTicket(publicKey, ticket, 'collab')).toMatchObject({
      ok: true,
      claims: { aud: 'collab', uid: me, ws: workspaceId, doc },
    });
  });

  it('refuses a document that is deleted or not in the workspace', async () => {
    await expect(caller().collabTicket({ workspaceId, id: deletedDoc })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(caller().collabTicket({ workspaceId, id: randomUUID() })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('refuses someone who is not a member, as if the workspace did not exist', async () => {
    const outsider = caller({
      session: { userId: stranger, email: 'm@example.com', sessionId },
      actor: { kind: 'human', userId: stranger },
    });
    await expect(outsider.ticket({ workspaceId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('refuses an agent and an API token, which have no sign-in session to re-check', async () => {
    const agent = caller({ actor: { kind: 'agent', userId: me, origin: 'mcp' } });
    await expect(agent.ticket({ workspaceId })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const token = caller({ session: { userId: me, email: 'me@example.com' } });
    await expect(token.ticket({ workspaceId })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('says so plainly on an install that issues no tickets', async () => {
    const selfHost = caller({ tickets: undefined });
    await expect(selfHost.ticket({ workspaceId })).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});
