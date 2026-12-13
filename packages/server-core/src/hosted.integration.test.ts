/**
 * The hosted API, the way the Vercel route handler calls it, against real
 * Postgres.
 *
 * Supabase is stood in for by a key set this test serves and a token it signs
 * with the matching key: hosted sign-in trusts only the project's published
 * keys, and this proves the app reads them. The edge is stood in for by a
 * `fetch` that records what the app publishes. The whole stack (GoTrue with
 * asymmetric keys, PgBouncer, the real Worker) runs in the hosted e2e job.
 *
 * SKIPS loudly with no database. It does not pass.
 */

import { randomUUID } from 'node:crypto';
import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { type Database, closeDb, createDb } from '@stoop/db';
import { runMigrations } from '@stoop/db/migrate';
import {
  APP_INTERNAL_PATHS,
  SIGNATURE_HEADER,
  generateTicketKeys,
  signInternalRequest,
  verifyInternalRequest,
} from '@stoop/realtime';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadHostedEnv } from './hosted-env.js';
import { type HostedApp, createHostedApp, trustedRequest } from './hosted.js';

const ADMIN_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const APP_ROLE = 'stoop_hosted_test';
const APP_PASSWORD = 'hosted-test-only';
const EDGE_KEY = 'an-edge-internal-key-of-at-least-32-characters';
const COOKIE = 'sb-stoop-auth-token';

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
      'SKIPPED: packages/server-core/src/hosted.integration.test.ts needs a real Postgres.',
      `  reason: ${unreachable}`,
      '',
      '  The hosted API was NOT checked.',
      '',
    ].join('\n'),
  );
}

const b64url = (data: ArrayBuffer | Uint8Array | string) =>
  Buffer.from(typeof data === 'string' ? data : new Uint8Array(data)).toString('base64url');

const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };

describe.skipIf(unreachable !== null)('the hosted API', () => {
  // biome-ignore lint/style/noNonNullAssertion: describe.skipIf guarantees this ran only when set.
  const adminUrl = ADMIN_URL!;
  let admin: Database;
  let app: HostedApp;
  let supabase: Server;
  let supabaseUrl: string;
  let signingKey: CryptoKey;

  /** What the app sent the edge: path, body, and whether the signature held. */
  const published: { path: string; body: string; signed: boolean }[] = [];

  const suffix = randomUUID().slice(0, 8);
  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  const channelId = randomUUID();
  const person = randomUUID();

  /** An access token as Supabase would sign it, in the cookie `@supabase/ssr` writes. */
  async function cookieFor(userId: string): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const header = b64url(JSON.stringify({ alg: 'ES256', kid: 'test', typ: 'JWT' }));
    const payload = b64url(
      JSON.stringify({
        iss: `${supabaseUrl}/auth/v1`,
        aud: 'authenticated',
        role: 'authenticated',
        sub: userId,
        email: `grace-${suffix}@example.test`,
        session_id: randomUUID(),
        iat: now,
        exp: now + 600,
      }),
    );
    const signature = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      signingKey,
      new TextEncoder().encode(`${header}.${payload}`),
    );
    const token = `${header}.${payload}.${b64url(signature)}`;
    return `${COOKIE}=base64-${b64url(JSON.stringify({ access_token: token }))}`;
  }

  const call = (path: string, init: RequestInit = {}) =>
    app.handle(new Request(`https://stoop.test${path}`, init));

  beforeAll(async () => {
    await runMigrations(process.env.TEST_MIGRATION_DATABASE_URL ?? adminUrl);
    admin = createDb(adminUrl, { max: 2 });
    await admin.execute(`drop role if exists ${APP_ROLE}`);
    await admin.execute(
      `create role ${APP_ROLE} login password '${APP_PASSWORD}' nobypassrls in role stoop_app`,
    );

    // Supabase's published keys, and the private half this test signs with.
    const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ])) as CryptoKeyPair;
    signingKey = pair.privateKey;
    const jwk = {
      ...(await crypto.subtle.exportKey('jwk', pair.publicKey)),
      kid: 'test',
      alg: 'ES256',
      use: 'sig',
    };
    supabase = createServer((request, response) => {
      if (request.url === '/auth/v1/.well-known/jwks.json') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ keys: [jwk] }));
        return;
      }
      response.writeHead(404).end();
    });
    await new Promise<void>((resolve) => supabase.listen(0, '127.0.0.1', resolve));
    supabaseUrl = `http://127.0.0.1:${(supabase.address() as AddressInfo).port}`;

    const url = new URL(adminUrl);
    url.username = APP_ROLE;
    url.password = APP_PASSWORD;

    const env = loadHostedEnv({
      STOOP_HOSTED: 'true',
      NODE_ENV: 'test',
      DATABASE_URL: url.toString(),
      // Follows the run: CI repeats these suites through PgBouncer in
      // transaction mode, where prepared statements must be off.
      DATABASE_POOL_MODE:
        process.env.DATABASE_POOL_MODE === 'transaction' ? 'transaction' : 'session',
      APP_URL: 'https://stoop.test',
      SUPABASE_URL: supabaseUrl,
      SUPABASE_SECRET_KEY: 'sb_secret_test',
      ENCRYPTION_MASTER_KEY: 'a'.repeat(64),
      S3_ENDPOINT: 'http://127.0.0.1:9',
      S3_ACCESS_KEY_ID: 'key',
      S3_SECRET_ACCESS_KEY: 'secret',
      EDGE_URL: 'https://rt.stoop.test',
      EDGE_INTERNAL_KEY: EDGE_KEY,
      EDGE_TICKET_PRIVATE_KEY: (await generateTicketKeys()).privateKey,
      AUTH_ATTEMPTS_PER_MINUTE: '3',
      DUE_JOBS_ENABLED: 'true',
      AGENT_SCHEDULER_ENABLED: 'false',
    });

    const edge: typeof fetch = async (input, init) => {
      const target = new URL(input instanceof Request ? input.url : String(input));
      const body = String(init?.body ?? '');
      const header = new Headers(init?.headers).get(SIGNATURE_HEADER);
      published.push({
        path: target.pathname,
        body,
        signed: await verifyInternalRequest(EDGE_KEY, header, {
          method: 'POST',
          path: target.pathname,
          body,
        }),
      });
      return new Response('{}', { status: 200 });
    };
    app = createHostedApp(env, { fetch: edge, log: silent });

    await admin.execute(
      `insert into users (id, name, email) values ('${person}', 'Grace', 'grace-${suffix}@example.test')`,
    );
    await admin.execute(
      `insert into organizations (id, name, slug) values ('${organizationId}', 'T', 'hosted-${suffix}')`,
    );
    await admin.execute(
      `insert into workspaces (id, organization_id, name, slug) values ('${workspaceId}', '${organizationId}', 'W', 'hosted-${suffix}')`,
    );
    await admin.execute(
      `insert into members (workspace_id, user_id, role) values ('${workspaceId}', '${person}', 'owner')`,
    );
    await admin.execute(
      `insert into channels (id, workspace_id, type, name, slug) values ('${channelId}', '${workspaceId}', 'public', 'general', 'general')`,
    );
    await admin.execute(
      `insert into threads (workspace_id, owner_type, owner_channel_id) values ('${workspaceId}', 'channel', '${channelId}')`,
    );
    await admin.execute(
      `insert into channel_members (workspace_id, channel_id, user_id) values ('${workspaceId}', '${channelId}', '${person}')`,
    );
  }, 120_000);

  afterAll(async () => {
    if (admin) {
      await admin.execute(`delete from workspaces where id = '${workspaceId}'`);
      await admin.execute(`delete from organizations where id = '${organizationId}'`);
      await admin.execute(`delete from users where id = '${person}'`);
    }
    supabase?.close();
    if (admin) {
      // The app's pool holds connections as the role; force them closed.
      await admin.execute(
        `select pg_terminate_backend(pid) from pg_stat_activity where usename = '${APP_ROLE}'`,
      );
      await admin.execute(`drop role if exists ${APP_ROLE}`);
      await closeDb(admin);
    }
  });

  it('answers the health check, with the edge as its realtime', async () => {
    const response = await call('/api/health');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: 'ok',
      database: 'ok',
      realtime: 'edge',
      auth: 'hosted',
    });
  });

  it('serves tRPC to nobody as nobody', async () => {
    const response = await call('/api/trpc/user.me');
    expect(response.status).toBe(401);
  });

  it('knows a person by a token signed with Supabase’s published key', async () => {
    const response = await call('/api/trpc/user.me', {
      headers: { cookie: await cookieFor(person) },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { result: { data: { json: { id: string } } } };
    expect(body.result.data.json.id).toBe(person);
  });

  it('sends what a write changed to the edge, signed', async () => {
    const before = published.length;
    const response = await call('/api/trpc/message.send', {
      method: 'POST',
      headers: { cookie: await cookieFor(person), 'content-type': 'application/json' },
      body: JSON.stringify({ json: { workspaceId, channelId, body: 'hello from Vercel' } }),
    });
    expect(response.status).toBe(200);

    const sent = published.slice(before);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((call) => call.path === '/internal/publish' && call.signed)).toBe(true);
    expect(sent.map((call) => call.body).join()).toContain(workspaceId);
  });

  it('gives no ticket to a sign-in that has ended, though its token still verifies', async () => {
    // The token is signed correctly, so ordinary requests accept it (see
    // above); its session is in no sign-in server's records. A ticket would
    // open a socket on the edge, which checks only the ticket's signature.
    const response = await call('/api/trpc/realtime.ticket', {
      method: 'POST',
      headers: { cookie: await cookieFor(person), 'content-type': 'application/json' },
      body: JSON.stringify({ json: { workspaceId } }),
    });
    expect(response.status).toBe(401);
  });

  it('answers many ticket requests at once on its few connections', async () => {
    // Each ticket request holds a connection for its transaction. The liveness
    // check once asked the shared pool for a second one; with every connection
    // held by such a request, nothing could move and the app hung (the hosted
    // e2e run found it). Eight at once against a pool of three.
    const cookie = await cookieFor(person);
    const statuses = await Promise.race([
      Promise.all(
        Array.from({ length: 8 }, async () => {
          const response = await call('/api/trpc/realtime.ticket', {
            method: 'POST',
            headers: { cookie, 'content-type': 'application/json' },
            body: JSON.stringify({ json: { workspaceId } }),
          });
          return response.status;
        }),
      ),
      new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), 15_000)),
    ]);
    expect(statuses).toEqual(Array(8).fill(401));
  }, 30_000);

  it('wakes the edge’s clock, signed, when a message is scheduled', async () => {
    const before = published.length;
    const sendAt = new Date(Date.now() + 5 * 60_000);
    const response = await call('/api/trpc/scheduledMessage.create', {
      method: 'POST',
      headers: { cookie: await cookieFor(person), 'content-type': 'application/json' },
      body: JSON.stringify({
        json: { workspaceId, channelId, body: 'standup in five', sendAt: sendAt.toISOString() },
        meta: { values: { sendAt: ['Date'] } },
      }),
    });
    expect(response.status).toBe(200);

    const pokes = published.slice(before).filter((sent) => sent.path === '/internal/ticker');
    expect(pokes).toHaveLength(1);
    expect(pokes[0]?.signed).toBe(true);
    expect(JSON.parse(pokes[0]?.body ?? '{}')).toEqual({ at: sendAt.toISOString() });
  });

  it('runs a signed tick for the edge, and refuses an unsigned one', async () => {
    const body = '{}';
    const signature = await signInternalRequest(EDGE_KEY, {
      method: 'POST',
      path: APP_INTERNAL_PATHS.tick,
      body,
    });
    const signed = await call(APP_INTERNAL_PATHS.tick, {
      method: 'POST',
      headers: { [SIGNATURE_HEADER]: signature },
      body,
    });
    expect(signed.status).toBe(200);
    expect(await signed.json()).toHaveProperty('more');

    const unsigned = await call(APP_INTERNAL_PATHS.tick, { method: 'POST', body });
    expect(unsigned.status).toBe(401);
  });

  it('runs the daily keep-awake query for a signed call only', async () => {
    const body = '{}';
    const signature = await signInternalRequest(EDGE_KEY, {
      method: 'POST',
      path: APP_INTERNAL_PATHS.keepAwake,
      body,
    });
    const signed = await call(APP_INTERNAL_PATHS.keepAwake, {
      method: 'POST',
      headers: { [SIGNATURE_HEADER]: signature },
      body,
    });
    expect(signed.status).toBe(200);
    expect(await signed.json()).toEqual({ ok: true });

    const unsigned = await call(APP_INTERNAL_PATHS.keepAwake, { method: 'POST', body });
    expect(unsigned.status).toBe(401);
  });

  it('serves no setup link, no sign-in proxy and nothing unknown', async () => {
    for (const path of ['/api/setup', '/api/setup/owner', '/auth/v1/settings', '/api/nope']) {
      expect((await call(path)).status, path).toBe(404);
    }
    expect((await call('/api/setup/owner', { method: 'POST', body: '{}' })).status).toBe(404);
  });

  it('meters a caller by the address Vercel saw, whatever they claim to be', async () => {
    const address = `198.51.100.${Math.floor(Math.random() * 250) + 1}-${suffix}`;
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      const response = await call('/api/invitations/redeem', {
        method: 'POST',
        headers: {
          'x-real-ip': address,
          // A new claimed address every time: if these counted, nothing would ever be limited.
          'cf-connecting-ip': `203.0.113.${i + 1}`,
          'x-forwarded-for': `192.0.2.${i + 1}`,
        },
        body: '{}',
      });
      statuses.push(response.status);
    }
    expect(statuses.slice(0, 3)).not.toContain(429);
    expect(statuses[3]).toBe(429);
  });
});

describe('trustedRequest', () => {
  it('keeps only the address Vercel sets', async () => {
    const { request, ip } = trustedRequest(
      new Request('https://stoop.test/api/x', {
        method: 'POST',
        headers: {
          'x-real-ip': '198.51.100.7',
          'cf-connecting-ip': '203.0.113.1',
          'x-forwarded-for': '192.0.2.1, 10.0.0.1',
        },
        body: 'kept',
      }),
    );
    expect(ip).toBe('198.51.100.7');
    expect(request.headers.get('cf-connecting-ip')).toBeNull();
    expect(request.headers.get('x-forwarded-for')).toBeNull();
    expect(await request.text()).toBe('kept');
  });
});
