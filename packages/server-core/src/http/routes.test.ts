import { APP_INTERNAL_PATHS, SIGNATURE_HEADER, signInternalRequest } from '@stoop/realtime';
import { describe, expect, it } from 'vitest';

import type { Services } from '../services.js';
import { aiToolsRoute, aiTurnRoute } from './ai.js';
import { healthRoute } from './health.js';
import { edgeTickRoute } from './internal.js';
import { redeemInvitationRoute } from './invitations.js';
import { mediaRoute } from './media.js';
import type { RouteInfo } from './respond.js';

/**
 * The shared HTTP routes, called the way either host calls them: a web Request
 * in, a Response out. What is checked here is what each route decides before it
 * touches anything: who may call it, and what it refuses. Self-host's e2e suite
 * drives them end to end through Fastify; the hosted suite drives them through
 * Next.
 */

const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };
const info: RouteInfo = { ip: '203.0.113.9', log: silent };

/** Services with nothing signed in and a database that answers. */
function services(overrides: Partial<Services> = {}): Services {
  return {
    env: { NODE_ENV: 'test' },
    db: { execute: async () => [] },
    signIn: null,
    identity: { db: { execute: async () => [] } },
    attempts: { check: () => ({ allowed: true, retryAfter: 0 }) },
    storageReady: true,
    realtimeMode: 'off',
    ...overrides,
  } as unknown as Services;
}

const url = (path: string) => `http://app.test${path}`;

describe('/api/health', () => {
  it('says ok when the database answers', async () => {
    const response = await healthRoute(services())(new Request(url('/api/health')), info);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: 'ok',
      database: 'ok',
      storage: 'ok',
      auth: 'off',
      realtime: 'off',
      mail: 'off',
    });
  });

  it('is 503 when the database does not', async () => {
    const down = services({
      db: {
        execute: async () => {
          throw new Error('connection refused');
        },
      } as never,
    });
    const response = await healthRoute(down)(new Request(url('/api/health')), info);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: 'unhealthy', database: 'unreachable' });
  });

  it('is degraded, not down, without object storage', async () => {
    const response = await healthRoute(services({ storageReady: false }))(
      new Request(url('/api/health')),
      info,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'degraded', storage: 'unreachable' });
  });
});

describe('the assistant routes', () => {
  it('refuses a turn from nobody', async () => {
    const request = new Request(url('/api/ai/turn'), {
      method: 'POST',
      body: JSON.stringify({ workspaceId: 'x', prompt: 'hi' }),
    });
    expect((await aiTurnRoute(services())(request, info)).status).toBe(401);
  });

  it('refuses the tool list to nobody', async () => {
    const request = new Request(url('/api/ai/tools?workspaceId=x'));
    expect((await aiToolsRoute(services())(request, info)).status).toBe(401);
  });
});

describe('/api/media', () => {
  const signer = { presignGet: async (key: string) => `https://files.test/${key}?sig=1` };

  it('is 503 with no object storage, before anything else', async () => {
    const response = await mediaRoute(services())(new Request(url('/api/media/a/b.png')), info);
    expect(response.status).toBe(503);
  });

  it('refuses the open internet', async () => {
    const response = await mediaRoute(services({ storage: signer as never }))(
      new Request(url('/api/media/a/b.png')),
      info,
    );
    expect(response.status).toBe(401);
  });
});

describe('/api/invitations/redeem', () => {
  it('turns a caller away once they are over the per-address budget', async () => {
    const keys: string[] = [];
    const limited = services({
      attempts: {
        check: (key: string) => {
          keys.push(key);
          return { allowed: false, retryAfter: 42 };
        },
      } as never,
    });
    const response = await redeemInvitationRoute(limited)(
      new Request(url('/api/invitations/redeem'), { method: 'POST', body: '{}' }),
      info,
    );
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('42');
    // Keyed on the address the transport worked out, not a header the caller chose.
    expect(keys).toEqual(['invitation_redeem:203.0.113.9']);
  });

  it('says plainly when the install has no sign-in server', async () => {
    const response = await redeemInvitationRoute(services())(
      new Request(url('/api/invitations/redeem'), { method: 'POST', body: '{}' }),
      info,
    );
    expect(response.status).toBe(503);
  });
});

describe('/api/internal/tick', () => {
  const key = 'an-edge-internal-key-of-at-least-32-characters';
  const clock = { tick: async () => ({ nextDueAt: '2026-10-30T12:00:00.000Z', more: false }) };
  const tick = (signature: string | null) =>
    edgeTickRoute(services({ edgeKey: key }), clock)(
      new Request(url(APP_INTERNAL_PATHS.tick), {
        method: 'POST',
        body: '{}',
        headers: signature ? { [SIGNATURE_HEADER]: signature } : {},
      }),
      info,
    );

  it('runs a pass for the edge and says when to come back', async () => {
    const signature = await signInternalRequest(key, {
      method: 'POST',
      path: APP_INTERNAL_PATHS.tick,
      body: '{}',
    });
    const response = await tick(signature);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ nextDueAt: '2026-10-30T12:00:00.000Z', more: false });
  });

  it('refuses anyone else', async () => {
    expect((await tick(null)).status).toBe(401);
  });

  it('is not there on an app with no edge key', async () => {
    const response = await edgeTickRoute(services(), clock)(
      new Request(url(APP_INTERNAL_PATHS.tick), { method: 'POST', body: '{}' }),
      info,
    );
    expect(response.status).toBe(404);
  });
});
