import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';

/**
 * Serving the web app from the same process as the API.
 *
 * The four-container contract (docs/PROJECT.md §13) means there is no separate
 * frontend container to route to — so this process has to answer for both. The
 * API owns everything under `/api`; Next owns the rest.
 *
 * Without this the image builds the web app, ships it, and never serves it:
 * every page 404s while the API answers perfectly. That is exactly what
 * happened, and only a real install caught it — a green build proves the
 * bundle exists, not that anything hands it to a browser.
 */

/** Where the built Next app lives, both in the image and in a dev checkout. */
function findWebRoot(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, '../../web'), // image + repo layout: apps/server/dist -> apps/web
    resolve(here, '../../../apps/web'),
  ];
  return candidates.find((dir) => existsSync(resolve(dir, '.next/BUILD_ID'))) ?? null;
}

export async function registerWebApp(app: FastifyInstance): Promise<boolean> {
  const dir = findWebRoot();

  if (!dir) {
    // Not fatal. The API is still fully usable — by the MCP server, by scripts,
    // and by a separately hosted frontend. Say so rather than dying, but say it
    // loudly enough that nobody mistakes a headless install for a broken one.
    app.log.warn(
      'No built web app found. Serving the API only. Run `pnpm build` in apps/web to include the UI.',
    );
    return false;
  }

  // Read before Next is imported: creating a production server sets NODE_ENV to
  // "production" as a side effect, which would make every environment look like one.
  const isProduction = process.env.NODE_ENV === 'production';

  const { default: next } = await import('next');
  const nextApp = next({ dev: false, dir });

  try {
    await nextApp.prepare();
  } catch (error) {
    // In production a build that exists but will not load is a broken image, and
    // dying is right. In development it is usually `next dev` (port 3001) wiping
    // `.next` underneath a build left by `pnpm build` — the web app is being
    // served by that process anyway, so carry on with the API alone.
    if (isProduction) throw error;
    app.log.warn(
      { err: error },
      'Built web app could not be loaded. Serving the API only; `next dev` serves the UI.',
    );
    return false;
  }

  const handle = nextApp.getRequestHandler();

  // Registered last and matching everything, so the API routes above always
  // win. `reply.hijack()` hands the socket to Next — without it Fastify would
  // also try to respond and the request would be answered twice.
  app.all('/*', async (request, reply) => {
    reply.hijack();
    await handle(request.raw, reply.raw);
  });

  app.log.info({ dir }, 'Web app mounted');
  return true;
}
