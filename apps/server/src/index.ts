import { readFileSync } from 'node:fs';
import { closeDb, createDb } from '@stoop/db';
import {
  createHuddleStore,
  createInProcessValkey,
  createPresenceStore,
  createSignalRelay,
  createValkeyBus,
} from '@stoop/realtime';
import {
  EnvError,
  createMemoryRateLimiter,
  createStorageClient,
  createStorageSigner,
  ensureBucket,
  loadEnv,
  signInFromEnv,
} from '@stoop/server-core';
import { buildServer } from './server.js';
import { announceSetupLink } from './setup.js';
import { createValkeyRateLimiter } from './valkey-rate-limit.js';
import { createValkeyConnections } from './valkey.js';

/**
 * Boot sequence.
 *
 * Order matters. Everything that can fail is checked before the port opens, so
 * a broken deployment fails immediately and visibly rather than accepting
 * traffic it cannot serve.
 */
function environment() {
  try {
    return loadEnv();
  } catch (error) {
    // Written for whoever is staring at a container that will not start.
    if (error instanceof EnvError) {
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }
}

async function main(): Promise<void> {
  const env = environment();
  const db = createDb(env.DATABASE_URL, {
    max: env.DATABASE_POOL_MAX,
    poolMode: env.DATABASE_POOL_MODE,
  });

  // The bucket is created here rather than by an `mc` sidecar — that sidecar
  // would be a fifth container. See docs/PROJECT.md §13.
  //
  // Storage is retried, then treated as degraded rather than fatal. Object
  // storage being briefly unreachable should cost you attachments and avatars,
  // not your whole tracker: the boards, the chat and the API have no dependency
  // on it. Refusing to boot here would also deadlock a compose start where
  // MinIO happens to come up a few seconds late.
  const storage = createStorageClient(env);
  let storageReady = false;

  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      await ensureBucket(storage, env.S3_BUCKET);
      storageReady = true;
      break;
    } catch (error) {
      if (attempt === 5) {
        console.error(
          [
            `Object storage at ${env.S3_ENDPOINT} is not reachable after 5 attempts.`,
            'Starting anyway — attachments and avatars will fail until it is back.',
            `Last error: ${describeError(error)}`,
          ].join('\n'),
        );
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
    }
  }

  /**
   * Live updates.
   *
   * Two backends behind one set of stores. With `VALKEY_URL`, presence, huddle
   * rosters and the event fan-out live in Valkey and any number of replicas
   * share them. Without it they live in this process's memory, which is
   * exactly right for the single process a self-hosted install runs and keeps
   * that install at four containers (app, Postgres, file storage, sign-in).
   *
   * Valkey is connected, not awaited: `createValkeyConnections` retries on its
   * own, so a Valkey that comes up two seconds late costs nothing — the same
   * reason storage above is degraded rather than fatal.
   */
  const shared = env.VALKEY_URL ? valkeyBackend(env.VALKEY_URL) : inProcessBackend();

  const realtime = {
    mode: shared.mode,
    bus: createValkeyBus({
      publisher: shared.publisher,
      subscriber: shared.subscriber,
      onListenerError: (error, event) => {
        console.error(`realtime: a listener for ${event.type} threw: ${describeError(error)}`);
      },
    }),
    presence: createPresenceStore({ client: shared.commands }),
    huddles: createHuddleStore({ client: shared.commands }),
    /**
     * Signalling shares the bus's two pub/sub connections rather than opening a
     * fourth and fifth. Both fan-outs see every message on that subscriber; the
     * relay's key prefix is one `parseTopic` refuses, so the event bus drops a
     * signal it was never meant to read, and the relay ignores anything that is
     * not on a channel it subscribed to.
     */
    relay: createSignalRelay({
      publisher: shared.publisher,
      subscriber: shared.subscriber,
      onError: (error) => {
        console.error(`realtime: the huddle relay threw: ${describeError(error)}`);
      },
    }),
  };

  // Read before the server is built: Fastify needs the certificate at
  // construction, not at listen. Computing it here and only using it to choose
  // a port — which is what this did originally — starts a plain HTTP server on
  // the HTTPS port and calls it TLS.
  const https = env.TLS_ENABLED
    ? { key: readFileSync(env.TLS_KEY_FILE), cert: readFileSync(env.TLS_CERT_FILE) }
    : undefined;

  const app = await buildServer({
    env,
    db,
    storageReady,
    // With Valkey, replicas share one budget, and it fails open if Valkey is
    // unreachable: a limiter that failed closed would turn a cache outage into
    // a total one, and what it protects is cost and load, never access. Without
    // Valkey there is one process, so its own memory is the whole budget.
    limits: shared.limits,
    // Wired even when the bucket check failed: storage may come back, and the
    // procedures fail per call rather than being absent for the process's life.
    storage: createStorageSigner(storage, env.S3_BUCKET),
    realtime,
    https,
  });

  const port = https ? env.HTTPS_PORT : env.PORT;
  await app.listen({ port, host: env.HOST });

  app.log.info(
    { url: env.APP_URL, tls: Boolean(https), realtime: shared.mode },
    `Stoop is listening on ${https ? 'https' : 'http'}://${env.HOST}:${port}`,
  );

  // While nobody has an account, say where the one-time setup link is. Warn
  // level, so it shows with LOG_LEVEL=warn too.
  const signIn = signInFromEnv(env);
  await announceSetupLink(db, signIn, env.APP_URL, app.log);
  // And when there is no sign-in server at all, say that nobody can sign in,
  // rather than leave an operator wondering why the sign-in page fails.
  if (!signIn) {
    app.log.warn(
      'No sign-in server is configured (AUTH_JWT_SECRET and AUTH_INTERNAL_URL, or SUPABASE_URL and SUPABASE_SECRET_KEY): nobody can sign in; only API tokens work.',
    );
  }

  /**
   * Graceful shutdown.
   *
   * In-flight requests finish, then connections close. Without this a deploy
   * drops whatever was mid-flight, which shows up as unexplained errors in the
   * client at exactly the moment someone is watching the release.
   */
  let closing = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (closing) return;
    closing = true;
    app.log.info({ signal }, 'shutting down');

    // Bounded, so a stuck connection cannot hold the process open forever and
    // force the orchestrator to SIGKILL it.
    const timer = setTimeout(() => {
      app.log.error('shutdown timed out after 15s, exiting anyway');
      process.exit(1);
    }, 15_000);
    timer.unref();

    try {
      // Order: stop accepting, then release. `app.close()` runs the gateway's
      // teardown hook, which releases every subscription it holds — doing that
      // after the connections were already gone would leave them held until the
      // process died.
      await app.close();
      await realtime.bus.close();
      await shared.close();
      await closeDb(db);
      storage.destroy();
      process.exit(0);
    } catch (error) {
      app.log.error({ err: error }, 'error during shutdown');
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

/** Presence, rosters, fan-out and rate limits in Valkey, shared by every replica. */
function valkeyBackend(url: string) {
  const valkey = createValkeyConnections({
    url,
    onError: (error, role) => {
      // Logged, never thrown: an unhandled 'error' on an ioredis client would
      // take the process down over a dependency the app can run without.
      console.warn(`Valkey (${role}) is not reachable: ${describeError(error)}`);
    },
  });
  return {
    mode: 'valkey' as const,
    commands: valkey.commands,
    publisher: valkey.publisher,
    subscriber: valkey.subscriber,
    limits: createValkeyRateLimiter(valkey.commands),
    close: () => valkey.close(),
  };
}

/** The same, in this process's memory. Correct for one replica only. */
function inProcessBackend() {
  const memory = createInProcessValkey();
  return {
    mode: 'in-process' as const,
    commands: memory.commands,
    publisher: memory.publisher,
    subscriber: memory.subscriber,
    limits: createMemoryRateLimiter(),
    close: () => memory.close(),
  };
}

/**
 * AWS SDK errors often carry an empty `message` and put the useful part in
 * `name` or `code`, which is how a failure ends up logged as "Cause: " with
 * nothing after it.
 */
function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const parts = [error.name, error.message].filter((p) => p && p.length > 0);
  const code = (error as { code?: string }).code;
  if (code && !parts.includes(code)) parts.push(code);
  return parts.join(': ') || 'no further detail available';
}

main().catch((error: unknown) => {
  console.error('Stoop failed to start.');
  console.error(error instanceof Error ? (error.stack ?? error.message) : error);
  process.exit(1);
});
