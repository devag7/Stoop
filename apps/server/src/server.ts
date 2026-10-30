import { appRouter } from '@stoop/api';
import type { Context, RateLimiter, StorageSigner } from '@stoop/api';
import { resolveActor } from '@stoop/auth';
import type { Database } from '@stoop/db';
import type { HuddleStore, PresenceStore, RealtimeBus, SignalRelay } from '@stoop/realtime';
import {
  type Env,
  REDACTED_PATHS,
  aiToolsRoute,
  aiTurnRoute,
  createRequestContext,
  createServices,
  healthRoute,
  mediaRoute,
  redeemInvitationRoute,
  signInOptionsRoute,
  startJobs,
  startScheduler,
  trpcErrorLogger,
  trpcResponseMeta,
} from '@stoop/server-core';
import { type CreateFastifyContextOptions, fastifyTRPCPlugin } from '@trpc/server/adapters/fastify';
import Fastify, { type FastifyInstance } from 'fastify';
import { mountRoute, toWebRequest } from './fetch-route.js';
import { COLLAB_PATH, createCollabServer } from './realtime/collab.js';
import { REALTIME_PATH, createGateway } from './realtime/gateway.js';
import { registerSetupRoutes } from './setup.js';
import { registerAuthProxy } from './sign-in.js';
import { registerWebApp } from './web.js';

/**
 * The HTTP surface.
 *
 * One process serves everything: the tRPC API, the auth routes, and the health
 * check the container orchestrator polls. Splitting these apart would mean more
 * containers, and the four-container promise is what makes self-hosting a
 * single command. See docs/PROJECT.md §13.
 */

export interface BuildServerOptions {
  env: Env;
  db: Database;
  /** False when object storage could not be reached at boot. */
  storageReady?: boolean;
  /**
   * Signs the URLs the browser uploads to and downloads from.
   *
   * Optional for the same reason `realtime` is: an instance whose MinIO is
   * still starting serves everything except attachments, and the procedure
   * layer answers with a clear internal error rather than a stack trace from
   * an SDK that was never configured.
   */
  storage?: StorageSigner;
  /**
   * Where the rate-limit counters live.
   *
   * Supplied by `index.ts` as a Valkey-backed limiter when there is a Valkey,
   * so several replicas share one budget. Absent falls back to a per-process
   * one — see `rate-limit.ts` for what that costs.
   */
  limits?: RateLimiter;
  /**
   * Live updates.
   *
   * Optional, and absent means the app serves everything except realtime — the
   * same trade `/api/health` makes for object storage. A self-hoster whose
   * Valkey is slow to start gets a working tracker, not a failed install.
   */
  realtime?: {
    bus: RealtimeBus;
    presence: PresenceStore;
    /** Huddles. Absent means the gateway refuses a `huddle` frame outright. */
    huddles?: HuddleStore;
    /** Cross-process signalling. Absent means huddles work within one process. */
    relay?: SignalRelay;
    /**
     * Where the shared state lives: Valkey (any number of replicas), or this
     * process's memory (one replica only). Reported by `/api/health`.
     */
    mode?: 'valkey' | 'in-process';
  };
  /**
   * TLS material. Fastify only accepts this at construction, which is why it
   * is threaded through here rather than handed to `listen`.
   */
  https?: { key: Buffer; cert: Buffer };
}

export async function buildServer({
  env,
  db,
  storageReady = true,
  storage,
  limits: suppliedLimits,
  realtime,
  https,
}: BuildServerOptions): Promise<FastifyInstance> {
  /**
   * Everything a request needs, built once: sealing, the model gateway, email,
   * limits, sign-in and the assistant. The same bundle the hosted route
   * handler builds, so each route behaves the same on either.
   */
  const services = createServices({
    env,
    db,
    storageReady,
    ...(storage ? { storage } : {}),
    ...(suppliedLimits ? { limits: suppliedLimits } : {}),
    ...(realtime ? { bus: realtime.bus, realtimeMode: realtime.mode ?? 'valkey' } : {}),
  });
  const { signIn, identity, agent, bus } = services;

  const app = Fastify({
    ...(https ? { https } : {}),
    logger: {
      level: env.LOG_LEVEL,
      redact: { paths: [...REDACTED_PATHS], censor: '[redacted]' },
    },
    // Off unless explicitly enabled. See TRUST_PROXY in env.ts — trusting
    // X-Forwarded-For unconditionally would let a caller choose the IP that
    // auth rate limiting keys on.
    trustProxy: env.TRUST_PROXY,
    bodyLimit: 10 * 1024 * 1024,

    /**
     * How long a single route parameter may be.
     *
     * Fastify defaults to 100 characters, and a batched tRPC query puts every
     * procedure name into one parameter: `/api/trpc/a.b,c.d,e.f`. Seven
     * procedures is 102 characters, so a page that asked for seven things at
     * once was answered `414 URI Too Long` while a three-procedure page at 43
     * characters was fine.
     *
     * The failure is the worst shape available. The *whole batch* fails, so
     * the page renders "not found" beside an empty sidebar, neither of which
     * is true, and the 414 never reaches a log because it is
     * refused by the router before any handler runs. It survives a reload,
     * which rules out the first three things anybody would suspect.
     *
     * 1000 is arbitrary but far past any batch this client will build: the
     * longest today is a tenth of it, and a batch approaching this is one
     * nobody is watching the size of.
     */
    // Under `routerOptions`, not at the top level. Fastify 5 still accepts the
    // top-level spelling but emits FSTDEP022 on every boot for it, and removes
    // it in 6 — so the fix for a batch that silently 414'd would itself have
    // stopped working on the next major.
    routerOptions: { maxParamLength: 1000 },
    // Request-log volume is controlled by LOG_LEVEL rather than Fastify's
    // `disableRequestLogging`, which is deprecated in 5 and gone in 6. Set
    // LOG_LEVEL=warn in production to keep only errors; the access log belongs
    // to whatever sits in front anyway.
  });

  // The routes shared with the hosted handler: one implementation each, in
  // `@stoop/server-core/src/http`.
  mountRoute(app, 'GET', '/api/health', healthRoute(services));
  mountRoute(app, 'POST', '/api/ai/turn', aiTurnRoute(services));
  mountRoute(app, 'GET', '/api/ai/tools', aiToolsRoute(services));
  mountRoute(app, 'POST', '/api/invitations/redeem', redeemInvitationRoute(services));
  mountRoute(app, 'GET', '/api/media/*', mediaRoute(services));
  mountRoute(app, 'GET', '/api/sign-in/options', signInOptionsRoute(services));

  // A self-hosted GoTrue, reached by browsers at APP_URL/auth/v1, and the
  // one-time link that creates the install's first owner.
  if (signIn?.kind === 'self-host') {
    await registerAuthProxy(app, signIn.internalUrl);
    registerSetupRoutes(app, { db, signIn, limiter: services.attempts });
  }

  /**
   * Scheduled agents, on a timer in this process.
   *
   * In-process because the four-container rule outranks the convenience of a
   * worker (§13). Registered here rather than beside the driver because it
   * needs the Fastify logger, and stopped on close so a timer does not keep the
   * event loop alive through a graceful shutdown.
   */
  const scheduler = startScheduler({
    db,
    agent,
    ...(bus ? { bus } : {}),
    log: app.log,
    enabled: env.AGENT_SCHEDULER_ENABLED,
  });

  /**
   * Reminders coming due and scheduled messages going out — see `jobs/`. Given
   * the same bus the requests use, so what they write reaches open tabs.
   */
  const jobs = startJobs({ db, bus, log: app.log, enabled: env.DUE_JOBS_ENABLED });

  app.addHook('onClose', async () => {
    scheduler.stop();
    jobs.stop();
  });

  await app.register(fastifyTRPCPlugin, {
    prefix: '/api/trpc',
    trpcOptions: {
      router: appRouter,
      createContext: ({ req }: CreateFastifyContextOptions): Promise<Context> =>
        createRequestContext(services, toWebRequest(req), req.log),
      // The seq header and error logging, shared with the hosted handler.
      responseMeta: trpcResponseMeta,
      onError: trpcErrorLogger(app.log),
    },
  });
  /**
   * The WebSocket gateway.
   *
   * Registered on the raw server's `upgrade` event rather than as a Fastify
   * route, because an upgrade never becomes a Fastify request — it is a socket
   * that stops speaking HTTP after the handshake. The listener is added before
   * `registerWebApp` for the same reason every API route is: Next's catch-all
   * would otherwise answer it. `next dev` also runs its own hot-reload socket,
   * so a handler that claimed every upgrade would break the dev server; this one
   * returns without touching sockets whose path is not its own, leaving them to
   * whoever else is listening.
   */
  if (realtime) {
    // The check that stops any page on the internet opening an authenticated
    // socket to this server with the user's cookies. A WebSocket handshake is
    // not subject to the same-origin policy, so nothing else would.
    const allowedOrigins = [env.APP_URL, ...loopbackAliases(env.APP_URL, env.NODE_ENV)];

    const gateway = createGateway({
      db,
      router: appRouter,
      bus: realtime.bus,
      presence: realtime.presence,
      ...(realtime.huddles ? { huddles: realtime.huddles } : {}),
      ...(realtime.relay ? { relay: realtime.relay } : {}),
      iceServers: env.STOOP_ICE_SERVERS,
      // The check that stops any page on the internet opening an authenticated
      // socket to this server with the user's cookies. A WebSocket handshake is
      // not subject to the same-origin policy, so nothing else would.
      allowedOrigins,
      resolve: async (request) => {
        // A socket outlives its token's next refresh, so it also asks whether
        // the sign-in it was opened with has been signed out.
        const resolved = await resolveActor(toWebRequest(request), {
          ...identity,
          requireLiveSession: true,
        });
        return { session: resolved.session, actor: resolved.actor };
      },
      log: app.log,
    });

    /**
     * Collaborative documents, on their own path.
     *
     * A second upgrade handler rather than one multiplexed socket. The two
     * protocols have nothing in common — one carries our own frames, the other
     * carries Yjs sync messages — and multiplexing them would mean writing a
     * framing layer whose only job is to undo the multiplexing.
     */
    const collab = createCollabServer({
      db,
      router: appRouter,
      allowedOrigins,
      resolve: async (request) => {
        // A socket outlives its token's next refresh, so it also asks whether
        // the sign-in it was opened with has been signed out.
        const resolved = await resolveActor(toWebRequest(request), {
          ...identity,
          requireLiveSession: true,
        });
        return { session: resolved.session, actor: resolved.actor };
      },
      log: app.log,
    });

    app.server.on('upgrade', (request, socket, head) => {
      // Each handler returns without touching the socket when the path is not
      // its own, so both can listen — and `next dev`'s hot-reload socket, which
      // is neither, still reaches whoever else is listening.
      gateway.handleUpgrade(request, socket, head);
      collab.handleUpgrade(request, socket, head);
    });

    app.addHook('onClose', async () => {
      await Promise.allSettled([gateway.close(), collab.close()]);
    });

    app.log.info({ realtime: REALTIME_PATH, collab: COLLAB_PATH }, 'realtime ready');
  }

  // Last, deliberately: this is a catch-all, so every API route has to be
  // registered before it or Next would swallow them.
  await registerWebApp(app);

  return app;
}

/**
 * The same address, reached by its other local names — in development only.
 *
 * `APP_URL` on a laptop is often a LAN address, because that is what colleagues
 * on the same wifi have to type. The person who set it then opens
 * `localhost:3001` out of habit, and every realtime upgrade is refused with a
 * line about an unexpected origin — correctly, and unhelpfully, because both
 * names are the same machine.
 *
 * Only the loopback names, only the port already configured, and never in
 * production: the check this widens is what stops a page on the internet
 * opening an authenticated socket with somebody's cookies, and a production
 * origin has no business being reachable as `localhost` anyway.
 */
function loopbackAliases(appUrl: string, nodeEnv: string): string[] {
  if (nodeEnv === 'production') return [];

  try {
    const url = new URL(appUrl);
    const port = url.port ? `:${url.port}` : '';
    return [`${url.protocol}//localhost${port}`, `${url.protocol}//127.0.0.1${port}`].filter(
      (origin) => origin !== url.origin,
    );
  } catch {
    return [];
  }
}
