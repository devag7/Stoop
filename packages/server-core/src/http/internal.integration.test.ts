/**
 * The endpoints the hosted edge calls back on, against real Postgres and a
 * real GoTrue sign-in.
 *
 * What a fake cannot show: that a request is refused unless it carries a
 * signature over exactly this method, path and body; that the person the edge
 * names must still be signed in (GoTrue's own session table); and that a
 * document saved through here is searchable by its words, as one saved by the
 * self-hosted collaboration server is.
 *
 * Needs the same setup as `packages/auth/src/supabase-session.integration.test.ts`.
 * SKIPS loudly without it. It does not pass.
 */

import { randomUUID } from 'node:crypto';

import {
  type Database,
  type GoTrueAdmin,
  closeDb,
  createDb,
  createGoTrueAdmin,
  serviceRoleToken,
} from '@stoop/db';
import { runMigrations } from '@stoop/db/migrate';
import {
  APP_INTERNAL_PATHS,
  SIGNATURE_HEADER,
  base64UrlDecode,
  base64UrlEncode,
  signInternalRequest,
} from '@stoop/realtime';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import type { Services } from '../services.js';
import { edgeAuthorizeRoute, edgeCollabLoadRoute, edgeCollabSaveRoute } from './internal.js';
import type { RouteHandler, RouteInfo } from './respond.js';

const ADMIN_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const GOTRUE_URL = process.env.TEST_GOTRUE_URL;
const JWT_SECRET = process.env.TEST_GOTRUE_JWT_SECRET;

const APP_ROLE = 'stoop_edge_internal_test';
const APP_PASSWORD = 'edge-internal-test-only';
const PASSWORD = 'a-long-enough-password';
const EDGE_KEY = 'an-edge-internal-key-of-at-least-32-characters';

async function probe(): Promise<string | null> {
  if (!ADMIN_URL) return 'neither TEST_DATABASE_URL nor DATABASE_URL is set';
  if (!GOTRUE_URL) return 'TEST_GOTRUE_URL is not set';
  if (!JWT_SECRET) return 'TEST_GOTRUE_JWT_SECRET is not set';
  try {
    const health = await fetch(`${GOTRUE_URL}/health`);
    return health.ok ? null : `GoTrue answered ${health.status} on /health`;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

const unreachable = await probe();
if (unreachable) {
  console.warn(
    [
      '',
      'SKIPPED: packages/server-core/src/http/internal.integration.test.ts needs Postgres and a real GoTrue.',
      `  reason: ${unreachable}`,
      '',
      '  The endpoints the hosted edge calls were NOT checked.',
      '',
    ].join('\n'),
  );
}

const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };
const info: RouteInfo = { ip: '203.0.113.9', log: silent };

describe.skipIf(unreachable !== null)('the endpoints the hosted edge calls', () => {
  // biome-ignore lint/style/noNonNullAssertion: describe.skipIf guarantees these are set.
  const adminUrl = ADMIN_URL!;
  // biome-ignore lint/style/noNonNullAssertion: as above.
  const gotrueUrl = GOTRUE_URL!;
  // biome-ignore lint/style/noNonNullAssertion: as above.
  const secret = JWT_SECRET!;

  let admin: Database;
  let asApp: Database;
  let gotrue: GoTrueAdmin;
  let services: Services;
  const created: string[] = [];

  const suffix = randomUUID().slice(0, 8);
  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  const general = randomUUID();
  const secretChannel = randomUUID();
  const doc = randomUUID();

  /** A real GoTrue sign-in: the user id, its session id and access token. */
  async function signIn(local: string) {
    const email = `${local}-${suffix}@example.test`;
    const user = await gotrue.createUser({ email, password: PASSWORD, emailConfirm: true });
    created.push(user.id);
    const response = await fetch(`${gotrueUrl}/token?grant_type=password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(response.status).toBe(200);
    const { access_token: token } = (await response.json()) as { access_token: string };
    const claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString());
    return { uid: user.id, sid: claims.session_id as string, token };
  }

  /** A request the way the edge sends one: signed over method, path and body. */
  async function call(
    route: RouteHandler,
    path: string,
    body: unknown,
    sign: { path?: string; body?: string; now?: number; key?: string } = {},
  ): Promise<Response> {
    const text = JSON.stringify(body);
    const signature = await signInternalRequest(sign.key ?? EDGE_KEY, {
      method: 'POST',
      path: sign.path ?? path,
      body: sign.body ?? text,
      ...(sign.now ? { now: sign.now } : {}),
    });
    return route(
      new Request(`http://app.test${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [SIGNATURE_HEADER]: signature },
        body: text,
      }),
      info,
    );
  }

  let grace: { uid: string; sid: string; token: string };

  beforeAll(async () => {
    await runMigrations(process.env.TEST_MIGRATION_DATABASE_URL ?? adminUrl);
    admin = createDb(adminUrl);
    gotrue = createGoTrueAdmin({ url: gotrueUrl, token: () => serviceRoleToken(secret) });
    await admin.execute(`drop role if exists ${APP_ROLE}`);
    await admin.execute(
      `create role ${APP_ROLE} login password '${APP_PASSWORD}' nobypassrls in role stoop_app`,
    );
    const url = new URL(adminUrl);
    url.username = APP_ROLE;
    url.password = APP_PASSWORD;
    asApp = createDb(url.toString());
    services = { db: asApp, edgeKey: EDGE_KEY } as unknown as Services;

    grace = await signIn('grace');
    const owner = randomUUID();
    await admin.execute(
      `insert into users (id, name, email) values ('${owner}', 'Ada', 'ada-${suffix}@example.test')`,
    );
    await admin.execute(
      `insert into organizations (id, name, slug) values ('${organizationId}', 'T', 'edge-${suffix}')`,
    );
    await admin.execute(
      `insert into workspaces (id, organization_id, name, slug) values ('${workspaceId}', '${organizationId}', 'W', 'edge-${suffix}')`,
    );
    await admin.execute(
      `insert into members (workspace_id, user_id, role) values ('${workspaceId}', '${owner}', 'owner'), ('${workspaceId}', '${grace.uid}', 'member')`,
    );
    await admin.execute(
      `insert into channels (id, workspace_id, type, name, slug) values
         ('${general}', '${workspaceId}', 'public', 'general', 'general'),
         ('${secretChannel}', '${workspaceId}', 'private', 'secret', 'secret')`,
    );
    await admin.execute(
      `insert into channel_members (workspace_id, channel_id, user_id) values ('${workspaceId}', '${secretChannel}', '${owner}')`,
    );
    await admin.execute(
      `insert into documents (id, workspace_id, title) values ('${doc}', '${workspaceId}', 'Plan')`,
    );
  }, 120_000);

  afterAll(async () => {
    for (const id of created) await gotrue?.deleteUser(id).catch(() => {});
    if (admin) {
      await admin.execute(`delete from workspaces where id = '${workspaceId}'`);
      await admin.execute(`delete from organizations where id = '${organizationId}'`);
      if (created.length > 0) {
        await admin.execute(
          `delete from users where id in (${created.map((id) => `'${id}'`).join(',')})`,
        );
      }
    }
    if (asApp) await closeDb(asApp);
    if (admin) {
      await admin.execute(`drop role if exists ${APP_ROLE}`);
      await closeDb(admin);
    }
  });

  const ask = (channelId: string, sign = {}) =>
    call(
      edgeAuthorizeRoute(services),
      APP_INTERNAL_PATHS.authorize,
      { uid: grace.uid, sid: grace.sid, ws: workspaceId, channelId },
      sign,
    );

  describe('the signature', () => {
    it('lets a correctly signed request through', async () => {
      const response = await ask(general);
      expect(response.status).toBe(200);
    });

    it('refuses a body changed after signing', async () => {
      const response = await ask(general, { body: '{"uid":"someone-else"}' });
      expect(response.status).toBe(401);
    });

    it('refuses a signature made for another path', async () => {
      const response = await ask(general, { path: APP_INTERNAL_PATHS.collabSave });
      expect(response.status).toBe(401);
    });

    it('refuses a signature older than five minutes', async () => {
      const response = await ask(general, { now: Date.now() - 10 * 60_000 });
      expect(response.status).toBe(401);
    });

    it('refuses a signature made with another key', async () => {
      const response = await ask(general, { key: 'not-the-edge-key-but-just-as-long-as-it' });
      expect(response.status).toBe(401);
    });

    it('is not there at all on an app with no edge key', async () => {
      const route = edgeAuthorizeRoute({ db: asApp } as unknown as Services);
      const response = await call(route, APP_INTERNAL_PATHS.authorize, {});
      expect(response.status).toBe(404);
    });
  });

  describe('authorize', () => {
    it('lets a member watch a public channel', async () => {
      expect(await (await ask(general)).json()).toEqual({ allowed: true });
    });

    it('says no for a private channel they are not in', async () => {
      expect(await (await ask(secretChannel)).json()).toEqual({ allowed: false });
    });

    it('says no for a channel that does not exist', async () => {
      expect(await (await ask(randomUUID())).json()).toEqual({ allowed: false });
    });
  });

  describe('documents', () => {
    const load = (who: { uid: string; sid: string }) =>
      call(edgeCollabLoadRoute(services), APP_INTERNAL_PATHS.collabLoad, {
        uid: who.uid,
        sid: who.sid,
        ws: workspaceId,
        doc,
      });

    it('loads nothing for a document never edited', async () => {
      const response = await load(grace);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ state: null });
    });

    it('saves a room state that loads back and is searchable by its words', async () => {
      const ydoc = new Y.Doc();
      const paragraph = new Y.XmlElement('paragraph');
      paragraph.insert(0, [new Y.XmlText('quarterly zeppelin budget')]);
      ydoc.getXmlFragment('default').insert(0, [paragraph]);
      const state = Y.encodeStateAsUpdate(ydoc);

      const saved = await call(edgeCollabSaveRoute(services), APP_INTERNAL_PATHS.collabSave, {
        uid: grace.uid,
        sid: grace.sid,
        ws: workspaceId,
        doc,
        state: base64UrlEncode(state),
      });
      expect(saved.status).toBe(200);

      const loaded = (await (await load(grace)).json()) as { state: string };
      const copy = new Y.Doc();
      Y.applyUpdate(copy, base64UrlDecode(loaded.state));
      expect(copy.getXmlFragment('default').toString()).toContain('quarterly zeppelin budget');

      const [row] = await admin.execute<{ found: boolean }>(
        `select search_tsv @@ plainto_tsquery('stoop_english', 'zeppelin') as found from documents where id = '${doc}'`,
      );
      expect(row?.found).toBe(true);
    });

    it('refuses a state that is not a document', async () => {
      const response = await call(edgeCollabSaveRoute(services), APP_INTERNAL_PATHS.collabSave, {
        uid: grace.uid,
        sid: grace.sid,
        ws: workspaceId,
        doc,
        state: base64UrlEncode(new Uint8Array([1, 2, 3, 250, 251])),
      });
      expect(response.status).toBe(400);
    });

    it('answers 404 for a document in no workspace they can see', async () => {
      const response = await call(edgeCollabLoadRoute(services), APP_INTERNAL_PATHS.collabLoad, {
        uid: grace.uid,
        sid: grace.sid,
        ws: workspaceId,
        doc: randomUUID(),
      });
      expect(response.status).toBe(404);
    });
  });

  describe('after signing out', () => {
    it('treats the person as nobody, though the edge still holds their ticket', async () => {
      const out = await fetch(`${gotrueUrl}/logout`, {
        method: 'POST',
        headers: { authorization: `Bearer ${grace.token}` },
      });
      expect(out.status).toBe(204);

      expect(await (await ask(general)).json()).toEqual({ allowed: false });
      const response = await call(edgeCollabLoadRoute(services), APP_INTERNAL_PATHS.collabLoad, {
        uid: grace.uid,
        sid: grace.sid,
        ws: workspaceId,
        doc,
      });
      expect(response.status).toBe(403);
    });
  });
});
