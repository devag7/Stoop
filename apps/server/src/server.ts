import { appRouter, createCallerFactory } from '@stoop/api';
import type { Context, RateLimiter, StorageSigner } from '@stoop/api';
import {
  AuthAttemptLimiter,
  type RedeemInvitationInput,
  betterAuthSessionResolver,
  createAuth,
  readClientIp,
  redeemInvitation,
  resolveActor,
} from '@stoop/auth';
import type { Database } from '@stoop/db';
import { createSmtpMailer, fromHeader } from '@stoop/mail';
import type { HuddleStore, PresenceStore, RealtimeBus, SignalRelay } from '@stoop/realtime';
import { AppError } from '@stoop/shared';
import type { TRPCError } from '@trpc/server';
import { type CreateFastifyContextOptions, fastifyTRPCPlugin } from '@trpc/server/adapters/fastify';
import Fastify, { type FastifyInstance } from 'fastify';
import { createAgentDriver, turnRequestSchema } from './ai/driver.js';
import { createAiGateway } from './ai/index.js';
import { startScheduler } from './ai/scheduler.js';
import type { Env } from './env.js';
import { startJobs } from './jobs/index.js';
import { createMemoryRateLimiter } from './rate-limit.js';
import { COLLAB_PATH, createCollabServer } from './realtime/collab.js';
import { REALTIME_PATH, createGateway } from './realtime/gateway.js';
import { createSecretSealer } from './secrets.js';
import { registerSetupRoutes } from './setup.js';
import {
  type SignIn,
  registerAuthProxy,
  registerSignInOptions,
  signInFromEnv,
  signInOptions,
} from './sign-in.js';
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

/**
 * What must never reach the log. Redaction is cheaper than an incident.
 *
 * Two of these are latent rather than live: nothing currently logs a provider
 * credential or a sealed row. They are here because the first person to add a
 * diagnostic near the AI path would otherwise print a plaintext API key, and
 * that is a decision nobody would be making on purpose.
 *
 * `*.credential` rather than `*.key`, deliberately. The plaintext provider key
 * is reached as `credential.key` (`ResolvedProviderKey`), while `key` on its
 * own is also an object-storage key or an idempotency key — the very things a
 * log line needs to find the request it describes. Censoring the container
 * keeps the credential out without blinding the log.
 *
 * `server.redact.test.ts` pins this list to those field names, so renaming the
 * field or trimming an entry fails rather than quietly widening what prints.
 */
export const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.token',
  '*.apiKey',
  '*.credential',
  '*.secret',
  '*.ciphertext',
] as const;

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
   * Not optional the way `storage` and `realtime` are.
   *
   * `ENCRYPTION_MASTER_KEY` is validated at boot, so a server that is running
   * has one. There is no degraded mode here on purpose: a missing sealer must
   * refuse to store a provider key, never store one in the clear.
   */
  const secrets = createSecretSealer(env);

  /**
   * Outbound model-provider requests.
   *
   * Holds no credential: one is passed per call, so revoking a key in the UI
   * takes effect on the next request rather than at the next restart.
   */
  const ai = createAiGateway();

  /**
   * Email from the app itself: invitations, for now.
   *
   * The same SMTP settings GoTrue sends its sign-up mail with. None means no
   * email, never a console stand-in: an invitation that only reached a log
   * would look sent to the admin who sent it. The invite screen shows the link
   * either way. Hosted Resend works here too, as `smtp.resend.com`.
   */
  const mailer =
    env.SMTP_HOST && env.MAIL_FROM_ADDRESS
      ? createSmtpMailer({
          host: env.SMTP_HOST,
          ...(env.SMTP_PORT ? { port: env.SMTP_PORT } : {}),
          ...(env.SMTP_USER ? { user: env.SMTP_USER } : {}),
          ...(env.SMTP_PASSWORD ? { password: env.SMTP_PASSWORD } : {}),
          from: fromHeader(env.MAIL_FROM_NAME, env.MAIL_FROM_ADDRESS),
        })
      : undefined;

  /**
   * Request throttling.
   *
   * Falls back to a per-process limiter when none is supplied, so a server
   * built without one is throttled rather than unlimited — the wrong default
   * here is the one that silently does nothing.
   */
  const limits = suppliedLimits ?? createMemoryRateLimiter();

  /**
   * The assistant.
   *
   * Built once: the tool registry is a read of the router, and the router does
   * not change while the process is running.
   */
  const agent = createAgentDriver({ db, router: appRouter, secrets, ai });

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

  const auth = createAuth({ db, env: process.env });
  const cookieSession = betterAuthSessionResolver(auth);
  const limiter = new AuthAttemptLimiter();

  /**
   * Supabase Auth, when configured. Its cookie is tried before better-auth's,
   * and both work side by side until better-auth is removed.
   */
  const signIn = signInFromEnv(env);
  /** What every request is resolved with: one place, so no route forgets a credential. */
  const identity = {
    db,
    cookieSession,
    limiter,
    ...(signIn ? { supabase: signIn.readCookie } : {}),
  };

  /**
   * Liveness and readiness.
   *
   * The compose healthcheck and the installer's readiness wait both poll this,
   * so it must stay cheap and must not require authentication. It touches the
   * database, because a server that cannot reach Postgres is not ready even
   * though its event loop is fine.
   */
  app.get('/api/health', async (_request, reply) => {
    try {
      await db.execute('SELECT 1');
    } catch {
      // 503, not 500: this is "not ready yet", which is exactly what an
      // orchestrator should retry rather than restart. The database is the one
      // dependency the app genuinely cannot serve without.
      return reply.status(503).send({
        status: 'unhealthy',
        database: 'unreachable',
      });
    }

    // Storage or sign-in being down is reported, not fatal. Returning 503 here
    // would make an orchestrator restart a server that is answering every
    // request except uploads or new sign-ins — which fixes nothing and takes
    // the rest down with it. Signed-in people keep working without GoTrue.
    const auth = await signInHealth(signIn);
    return {
      status: storageReady && auth !== 'unreachable' ? 'ok' : 'degraded',
      database: 'ok',
      storage: storageReady ? 'ok' : 'unreachable',
      auth,
      realtime: realtime?.mode ?? (realtime ? 'valkey' : 'off'),
      // Configured, not probed: an SMTP round trip per health check would be
      // a cost on someone else's server.
      mail: mailer ? 'smtp' : 'off',
      environment: env.NODE_ENV,
    };
  });

  /**
   * One assistant turn.
   *
   * Outside tRPC, and it has to be: a procedure runs its whole body in one
   * transaction, so a turn that wrote at step one and finished at step five
   * would hold that row's locks across every model round trip in between. The
   * driver makes each tool call its own short caller instead — the same shape
   * the WebSocket gateway uses, and every database touch is still a procedure.
   *
   * Authenticated exactly like tRPC is, through `resolveActor`, so a session
   * cookie or an API token both work and neither is trusted further than the
   * procedure layer trusts it.
   */
  app.post('/api/ai/turn', async (request, reply) => {
    const resolved = await resolveActor(toWebRequest(request.raw, request.body), identity);

    if (!resolved.session || !resolved.actor) {
      return reply.status(401).send({ error: 'Sign in to continue.' });
    }

    const parsed = turnRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: 'Some values were not valid.',
        fieldErrors: parsed.error.flatten().fieldErrors,
      });
    }

    // The caller's role in the workspace, resolved through the procedure layer
    // rather than read here — a membership check written a second time is a
    // membership check that can disagree with the first.
    const membership = await createCallerFactory(appRouter)({
      db,
      session: resolved.session,
      actor: resolved.actor,
      request: resolved.request,
      observed: {},
    })
      .workspace.byId({ workspaceId: parsed.data.workspaceId, id: parsed.data.workspaceId })
      .catch(() => null);

    if (!membership) {
      // Not found rather than forbidden, for the reason §9 gives: a workspace
      // id must not be confirmable by probing it.
      return reply.status(404).send({ error: 'That workspace does not exist.' });
    }

    const result = await agent.run({
      ...parsed.data,
      userId: resolved.actor.userId,
      email: resolved.session.email,
      role: membership.role,
      surface: 'web',
    });

    return reply.send(result);
  });

  /**
   * The tools this caller may use, in this workspace.
   *
   * Served rather than derived by the client, and that is the point. An MCP
   * binary compiled against a different version of the router than the instance
   * it connects to would advertise tools the server does not have — and the
   * failure would be a model choosing one and getting a 404 it cannot explain.
   * The registry is a read of *this* server's router, so the two cannot drift.
   *
   * Narrowed by role, so an agent acting for a guest is never offered a tool it
   * would be refused. That is a courtesy: the choke point checks the same
   * permission again when the call arrives.
   */
  app.get('/api/ai/tools', async (request, reply) => {
    const resolved = await resolveActor(toWebRequest(request.raw), identity);

    if (!resolved.session || !resolved.actor) {
      return reply.status(401).send({ error: 'Sign in to continue.' });
    }

    const workspaceId = (request.query as { workspaceId?: string })?.workspaceId;
    if (!workspaceId) {
      return reply.status(400).send({ error: 'workspaceId is required.' });
    }

    const membership = await createCallerFactory(appRouter)({
      db,
      session: resolved.session,
      actor: resolved.actor,
      request: resolved.request,
      observed: {},
    })
      .workspace.byId({ workspaceId, id: workspaceId })
      .catch(() => null);

    if (!membership) {
      return reply.status(404).send({ error: 'That workspace does not exist.' });
    }

    return reply.send({
      workspace: { id: membership.id, slug: membership.slug, name: membership.name },
      tools: agent.toolsFor(membership.role),
    });
  });

  /**
   * Redeem an invitation as a brand-new account.
   *
   * Not GoTrue's sign-up, which is off on an install with no mail, and
   * outside tRPC because tRPC's limiter keys on a
   * signed-in user and this caller has no account yet. So it takes the same
   * per-IP budget as sign-in instead: the token is 256 bits and cannot be
   * guessed, but an endpoint that creates accounts should not be free to hammer.
   * See `redeemInvitation` for why the invitation counts as verification.
   */
  app.post('/api/invitations/redeem', async (request, reply) => {
    const ip = readClientIp(toWebRequest(request.raw).headers) ?? request.ip ?? 'unknown';
    const verdict = limiter.check(`invitation_redeem:${ip}`);
    if (!verdict.allowed) {
      reply.header('retry-after', String(verdict.retryAfter));
      return reply.status(429).send({ error: 'Too many attempts. Wait a minute and try again.' });
    }

    if (!signIn) {
      return reply.status(503).send({ error: 'Sign-in is not set up on this server.' });
    }

    try {
      const result = await redeemInvitation(
        db,
        signIn.admin,
        request.body as RedeemInvitationInput,
      );
      return reply.status(201).send(result);
    } catch (error) {
      if (error instanceof AppError) {
        const status =
          error.code === 'NOT_FOUND'
            ? 404
            : error.code === 'FORBIDDEN'
              ? 403
              : error.code === 'CONFLICT'
                ? 409
                : error.code === 'VALIDATION_FAILED'
                  ? 400
                  : 500;
        return reply.status(status).send({ error: error.message });
      }
      request.log.error({ err: error }, 'invitation redeem failed');
      return reply.status(500).send({ error: 'That invitation could not be used.' });
    }
  });

  /**
   * A stored picture, by the path the database holds.
   *
   * Avatars and workspace logos live in the same bucket as every other upload,
   * which means every read of one needs a signature — and a signature expires.
   * So the column stores this path and never a URL, and this route mints a
   * fresh signature per request and redirects to it. A picture that still
   * renders a fortnight later is the whole point.
   *
   * Signed in is the whole rule. These are the least sensitive objects in the
   * system — a face and a logo, shown beside every message their owner has
   * written — and the key is an unguessable uuid under a workspace prefix. What
   * this does refuse is the open internet: no session, no picture.
   */
  app.get('/api/media/*', async (request, reply) => {
    if (!storage) {
      return reply.status(503).send({ error: 'This deployment has no object storage.' });
    }

    const resolved = await resolveActor(toWebRequest(request.raw), identity);
    if (!resolved.session || !resolved.actor) {
      return reply.status(401).send({ error: 'Sign in to continue.' });
    }

    const key = (request.params as Record<string, string>)['*'] ?? '';
    // The key came back from a client. Traversal is meaningless to S3, but a
    // key that walks out of its prefix is not something to sign on request.
    if (!key || key.includes('..')) {
      return reply.status(400).send({ error: 'That is not a file.' });
    }

    try {
      return reply.redirect(await storage.presignGet(key), 302);
    } catch (error) {
      request.log.error({ err: error }, 'could not sign a media URL');
      return reply.status(502).send({ error: 'That picture could not be fetched.' });
    }
  });

  // A self-hosted GoTrue, reached by browsers at APP_URL/auth/v1, and the
  // one-time link that creates the install's first owner.
  if (signIn?.kind === 'self-host') {
    await registerAuthProxy(app, signIn.internalUrl);
    registerSetupRoutes(app, { db, signIn, limiter });
  }
  // Which of the email-based sign-in screens this install can offer.
  registerSignInOptions(app, signInOptions(signIn, mailer !== undefined));

  // better-auth owns everything under /api/auth — sign-in, OAuth callbacks,
  // verification, password reset.
  app.route({
    method: ['GET', 'POST'],
    url: '/api/auth/*',
    async handler(request, reply) {
      const response = await auth.handler(toWebRequest(request.raw, request.body));
      reply.status(response.status);
      response.headers.forEach((value, key) => reply.header(key, value));
      return reply.send(response.body ? await response.text() : null);
    },
  });

  const bus = realtime?.bus;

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
      createContext: async ({ req }: CreateFastifyContextOptions): Promise<Context> => {
        const resolved = await resolveActor(toWebRequest(req), identity);
        return {
          db,
          session: resolved.session,
          actor: resolved.actor,
          request: resolved.request,
          ...(bus ? { bus } : {}),
          ...(storage ? { storage } : {}),
          secrets,
          ai,
          limits,
          ...(mailer ? { mailer } : {}),
          appUrl: env.APP_URL,
          log: req.log,
          // Filled in by the choke point with the workspace write counter this
          // request observed, and read back out by `responseMeta` below.
          observed: {},
        };
      },

      /**
       * Hand the client the workspace's write counter.
       *
       * This is the client half of "never a stale read after your own write". A
       * client remembers the highest value it has seen; a live event at or below
       * it is the echo of its own optimistic update, and a query response
       * carrying a lower one is a snapshot from before its write, to be refetched
       * rather than rendered.
       *
       * It rides on a header rather than in the body on purpose. Wrapping every
       * procedure's output in `{ data, seq }` would change the return type of all
       * eighty-five of them, every test that asserts on one, and every component
       * that reads one — to carry a number that belongs to the transport rather
       * than to any procedure.
       *
       * A batched request reports the highest counter any call in it observed.
       * The fence only ever has to be monotonic and no fresher than the data, and
       * the batch shares one response.
       */
      responseMeta({ ctx }: { ctx?: Context }) {
        const seq = ctx?.observed?.seq;
        if (seq === undefined) return {};
        return { headers: { 'x-stoop-seq': String(seq) } };
      },
      onError({ error, path }: { error: TRPCError; path?: string }) {
        // Only genuine faults are worth waking someone for. A FORBIDDEN or a
        // NOT_FOUND is the system working as designed.
        if (error.code === 'INTERNAL_SERVER_ERROR') {
          app.log.error({ err: error, path }, 'unhandled procedure error');
        }
      },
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
    const allowedOrigins = [
      env.APP_URL,
      ...(env.BETTER_AUTH_URL ? [env.BETTER_AUTH_URL] : []),
      ...loopbackAliases(env.APP_URL, env.NODE_ENV),
    ];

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
 * Whether the sign-in server answers. Self-hosted only: a hosted project is
 * Supabase's to watch, and probing it would need its key on every poll.
 */
async function signInHealth(
  signIn: SignIn | null,
): Promise<'ok' | 'unreachable' | 'hosted' | 'off'> {
  if (!signIn) return 'off';
  if (signIn.kind === 'hosted') return 'hosted';
  try {
    const response = await fetch(`${signIn.internalUrl.replace(/\/+$/, '')}/health`, {
      signal: AbortSignal.timeout(2000),
    });
    return response.ok ? 'ok' : 'unreachable';
  } catch {
    return 'unreachable';
  }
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

/**
 * Adapt a Node request into the web `Request` that better-auth and
 * `resolveActor` expect.
 */
function toWebRequest(
  req: { method?: string; url?: string; headers: NodeJS.Dict<string | string[]> },
  body?: unknown,
): Request {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) for (const v of value) headers.append(key, v);
    else if (value !== undefined) headers.set(key, value);
  }

  const host = headers.get('host') ?? 'localhost';
  const proto = headers.get('x-forwarded-proto') ?? 'http';
  const url = new URL(req.url ?? '/', `${proto}://${host}`);
  const method = req.method ?? 'GET';

  return new Request(url, {
    method,
    headers,
    body: method === 'GET' || method === 'HEAD' || body == null ? undefined : JSON.stringify(body),
  });
}
