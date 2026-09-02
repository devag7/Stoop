import { readFileSync } from 'node:fs';
import { closeDb, createDb } from '@sprintwire/db';
import { loadEnv } from './env.js';
import { buildServer } from './server.js';
import { createStorageClient, ensureBucket } from './storage.js';

/**
 * Boot sequence.
 *
 * Order matters. Everything that can fail is checked before the port opens, so
 * a broken deployment fails immediately and visibly rather than accepting
 * traffic it cannot serve.
 */
async function main(): Promise<void> {
  const env = loadEnv();
  const db = createDb(env.DATABASE_URL, { max: env.DATABASE_POOL_MAX });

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

  // Read before the server is built: Fastify needs the certificate at
  // construction, not at listen. Computing it here and only using it to choose
  // a port — which is what this did originally — starts a plain HTTP server on
  // the HTTPS port and calls it TLS.
  const https = env.TLS_ENABLED
    ? { key: readFileSync(env.TLS_KEY_FILE), cert: readFileSync(env.TLS_CERT_FILE) }
    : undefined;

  const app = await buildServer({ env, db, storageReady, https });

  const port = https ? env.HTTPS_PORT : env.PORT;
  await app.listen({ port, host: env.HOST });

  app.log.info(
    { url: env.APP_URL, tls: Boolean(https) },
    `SprintWire is listening on ${https ? 'https' : 'http'}://${env.HOST}:${port}`,
  );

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
      await app.close();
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
  console.error('SprintWire failed to start.');
  console.error(error instanceof Error ? (error.stack ?? error.message) : error);
  process.exit(1);
});
