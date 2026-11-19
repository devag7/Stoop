import type { HostedApp } from '@stoop/server-core/hosted';

/**
 * The hosted edition's API, as one handler for `app/api/[...path]/route.ts`.
 *
 * Inert unless `STOOP_HOSTED=true`. A self-hosted install runs this same web
 * app behind its own Fastify server, which answers every API path itself and
 * hands Next only the ones it does not know; for those this answers 404, as
 * Next did before, without loading any of the server.
 *
 * When on, the server (`@stoop/server-core/hosted`) is loaded and built once
 * per instance, on the first request, and reused by every request after it.
 */

type ServerModule = typeof import('@stoop/server-core/hosted');

const notFound = () =>
  new Response(JSON.stringify({ error: 'Not found.' }), {
    status: 404,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });

const misconfigured = () =>
  new Response(JSON.stringify({ error: 'The server is misconfigured.' }), {
    status: 500,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });

export function hostedApiHandler(
  options: {
    load?: () => Promise<ServerModule>;
    env?: Record<string, string | undefined>;
    log?: Pick<Console, 'error' | 'warn'>;
  } = {},
): (request: Request) => Promise<Response> {
  const env = options.env ?? process.env;
  const log = options.log ?? console;
  const load = options.load ?? (() => import('@stoop/server-core/hosted'));
  let app: Promise<HostedApp | null> | undefined;

  return async (request) => {
    if (env.STOOP_HOSTED !== 'true') return notFound();

    app ??= load()
      .then((server) => server.createHostedApp(server.loadHostedEnv(env, log.warn)))
      .catch((error: unknown) => {
        // Logged once per instance. The settings never reach the client: the
        // message names what is wrong, which is for the operator's eyes.
        log.error(error instanceof Error ? error.message : error);
        return null;
      });

    const ready = await app;
    return ready ? ready.handle(request) : misconfigured();
  };
}
