import { appRouter } from '@stoop/api';
import { resolveTicketPrincipal } from '@stoop/auth';
import { createDb } from '@stoop/db';
import { APP_INTERNAL_PATHS, EDGE_PATHS, createHttpBus, signedFetch } from '@stoop/realtime';
import { RATE_LIMITS } from '@stoop/shared';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import pino from 'pino';

import { createClock } from './clock.js';
import type { HostedEnv } from './hosted-env.js';
import { aiToolsRoute, aiTurnRoute } from './http/ai.js';
import { healthRoute } from './http/health.js';
import {
  edgeAuthorizeRoute,
  edgeCollabLoadRoute,
  edgeCollabSaveRoute,
  edgeKeepAwakeRoute,
  edgeTickRoute,
} from './http/internal.js';
import { redeemInvitationRoute } from './http/invitations.js';
import { MEDIA_PREFIX, mediaRoute } from './http/media.js';
import { type RouteHandler, json } from './http/respond.js';
import { signInOptionsRoute } from './http/sign-in-options.js';
import { type Log, REDACTED_PATHS } from './log.js';
import {
  attemptLimiterFrom,
  createPostgresRateLimiter,
  createTieredRateLimiter,
} from './postgres-rate-limit.js';
import { createMemoryRateLimiter } from './rate-limit.js';
import { createServices } from './services.js';
import { createStorageClient, createStorageSigner } from './storage.js';
import { createTicketIssuer } from './tickets.js';
import { createRequestContext, trpcErrorLogger } from './trpc-context.js';

/**
 * The hosted API: every route self-host serves, as one `(Request) => Response`
 * for a serverless function (`apps/web/app/api/[...path]/route.ts`).
 *
 * Built once per instance and reused by every request it serves. What differs
 * from self-host is only what a short-lived, many-copies process needs:
 *
 * - live updates go to the edge Worker over signed HTTP (`createHttpBus`),
 *   which holds the sockets; the app never subscribes to anything;
 * - limits that must hold across instances live in Postgres;
 * - no timers: the Worker's Ticker calls `/api/internal/tick`;
 * - no bucket creation at start: an R2 bucket is made once, by hand;
 * - no `/auth/v1` proxy and no setup link: browsers talk to Supabase directly,
 *   and anyone may sign up.
 */

export interface HostedApp {
  handle(request: Request): Promise<Response>;
}

export interface HostedOverrides {
  /** How the bus reaches the edge. Tests record it. */
  fetch?: typeof fetch;
  log?: Log;
}

const TRPC_PREFIX = '/api/trpc';

/**
 * Who is calling, by the one address header Vercel sets itself.
 *
 * `readClientIp` (`@stoop/auth`) prefers `cf-connecting-ip` and
 * `x-forwarded-for`, which is right behind Cloudflare's proxy or a reverse
 * proxy and wrong here: Vercel passes a client's own `cf-connecting-ip`
 * through untouched, and limits keyed on it would be the caller's to choose.
 * So both are dropped and only `x-real-ip` remains.
 */
export function trustedRequest(request: Request): { request: Request; ip: string | undefined } {
  const headers = new Headers(request.headers);
  headers.delete('cf-connecting-ip');
  headers.delete('x-forwarded-for');
  const ip = headers.get('x-real-ip')?.trim() || undefined;
  return { request: new Request(request, { headers }), ip };
}

export function createHostedApp(env: HostedEnv, overrides: HostedOverrides = {}): HostedApp {
  const log: Log =
    overrides.log ??
    pino({
      level: env.LOG_LEVEL,
      redact: { paths: [...REDACTED_PATHS], censor: '[redacted]' },
    });

  const db = createDb(env.DATABASE_URL, {
    max: env.DATABASE_POOL_MAX,
    poolMode: env.DATABASE_POOL_MODE,
  });

  const shared = createPostgresRateLimiter(db);
  const limits = createTieredRateLimiter({ local: createMemoryRateLimiter(), shared });

  const bus = createHttpBus({
    url: new URL(EDGE_PATHS.publish, env.EDGE_URL).toString(),
    secret: env.EDGE_INTERNAL_KEY,
    ...(overrides.fetch ? { fetch: overrides.fetch } : {}),
  });

  /**
   * Something just became due sooner than the clock may next look (a message
   * scheduled for 10:05): tell the edge's Ticker, so it is sent at 10:05 and
   * not at the next once-a-minute check. A failure is logged, never fatal:
   * that check still finds it.
   */
  const tickerUrl = new URL(EDGE_PATHS.tickerPoke, env.EDGE_URL).toString();
  const wake = async (at: Date) => {
    const response = await signedFetch(
      env.EDGE_INTERNAL_KEY,
      tickerUrl,
      { at: at.toISOString() },
      { ...(overrides.fetch ? { fetch: overrides.fetch } : {}), timeoutMs: 5_000 },
    );
    if (!response.ok) throw new Error(`the edge refused a ticker poke (${response.status})`);
  };

  const storage = createStorageClient(env);
  const services = createServices({
    env,
    db,
    storage: createStorageSigner(storage, env.S3_BUCKET),
    // Not probed at start: an instance lives for minutes, and a probe on every
    // cold start would be a request to R2 before every first page.
    storageReady: true,
    limits,
    attempts: attemptLimiterFrom(
      shared,
      env.AUTH_ATTEMPTS_PER_MINUTE ?? RATE_LIMITS.authAttemptsPerMinute,
    ),
    bus,
    tickets: createTicketIssuer(env.EDGE_TICKET_PRIVATE_KEY, {
      isLive: async (principal, tx) => (await resolveTicketPrincipal(tx, principal)) !== null,
    }),
    edgeKey: env.EDGE_INTERNAL_KEY,
    wake,
    realtimeMode: 'edge',
  });

  const clock = createClock({
    db,
    bus,
    log,
    agent: services.agent,
    jobs: env.DUE_JOBS_ENABLED,
    agents: env.AGENT_SCHEDULER_ENABLED,
  });

  /** `METHOD path` → handler. Everything not listed is a 404. */
  const routes = new Map<string, RouteHandler>([
    ['GET /api/health', healthRoute(services)],
    ['POST /api/ai/turn', aiTurnRoute(services)],
    ['GET /api/ai/tools', aiToolsRoute(services)],
    ['POST /api/invitations/redeem', redeemInvitationRoute(services)],
    ['GET /api/sign-in/options', signInOptionsRoute(services)],
    [`POST ${APP_INTERNAL_PATHS.authorize}`, edgeAuthorizeRoute(services)],
    [`POST ${APP_INTERNAL_PATHS.collabLoad}`, edgeCollabLoadRoute(services)],
    [`POST ${APP_INTERNAL_PATHS.collabSave}`, edgeCollabSaveRoute(services)],
    [`POST ${APP_INTERNAL_PATHS.tick}`, edgeTickRoute(services, clock)],
    [`POST ${APP_INTERNAL_PATHS.keepAwake}`, edgeKeepAwakeRoute(services)],
  ]);
  const media = mediaRoute(services);

  const trpc = (request: Request) =>
    fetchRequestHandler({
      endpoint: TRPC_PREFIX,
      req: request,
      router: appRouter,
      createContext: () => createRequestContext(services, request, log),
      onError: trpcErrorLogger(log),
    });

  return {
    async handle(incoming) {
      const { request, ip } = trustedRequest(incoming);
      const { pathname } = new URL(request.url);
      const info = { ...(ip ? { ip } : {}), log };

      try {
        if (pathname === TRPC_PREFIX || pathname.startsWith(`${TRPC_PREFIX}/`)) {
          return await trpc(request);
        }
        if (request.method === 'GET' && pathname.startsWith(MEDIA_PREFIX)) {
          return await media(request, info);
        }
        const route = routes.get(`${request.method} ${pathname}`);
        if (route) return await route(request, info);
        return json(404, { error: 'Not found.' });
      } catch (error) {
        log.error({ err: error, path: pathname }, 'hosted route failed');
        return json(500, { error: 'Something went wrong.' });
      }
    },
  };
}
