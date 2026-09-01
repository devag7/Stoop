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
  const storage = createStorageClient(env);
  try {
    await ensureBucket(storage, env.S3_BUCKET);
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    console.error(
      [
        `Could not reach object storage at ${env.S3_ENDPOINT}.`,
        'Attachments and avatars will not work until this is fixed.',
        `Cause: ${cause}`,
      ].join('\n'),
    );
    process.exit(1);
  }

  const app = await buildServer({ env, db });

  const https = env.TLS_ENABLED
    ? { key: readFileSync(env.TLS_KEY_FILE), cert: readFileSync(env.TLS_CERT_FILE) }
    : undefined;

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

main().catch((error: unknown) => {
  console.error('SprintWire failed to start.');
  console.error(error instanceof Error ? (error.stack ?? error.message) : error);
  process.exit(1);
});
