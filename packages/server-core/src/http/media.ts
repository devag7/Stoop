import { resolveActor } from '@stoop/auth';

import type { Services } from '../services.js';
import { type RouteHandler, json } from './respond.js';

export const MEDIA_PREFIX = '/api/media/';

/**
 * `GET /api/media/<key>`: a stored picture, by the path the database holds.
 *
 * Avatars and workspace logos live in the same bucket as every other upload,
 * so every read needs a signature, and a signature expires. The column stores
 * this path and never a URL, and this route mints a fresh signature per request
 * and redirects to it. A picture that still renders a fortnight later is the
 * whole point.
 *
 * Signed in is the whole rule. These are the least sensitive objects in the
 * system, and the key is an unguessable uuid under a workspace prefix. What
 * this does refuse is the open internet: no session, no picture.
 */
export function mediaRoute(services: Services): RouteHandler {
  return async (request, { log }) => {
    const storage = services.storage;
    if (!storage) return json(503, { error: 'This deployment has no object storage.' });

    const resolved = await resolveActor(request, services.identity);
    if (!resolved.session || !resolved.actor) {
      return json(401, { error: 'Sign in to continue.' });
    }

    const { pathname } = new URL(request.url);
    let key = '';
    try {
      key = pathname.startsWith(MEDIA_PREFIX)
        ? decodeURIComponent(pathname.slice(MEDIA_PREFIX.length))
        : '';
    } catch {
      key = '';
    }
    // The key came back from a client. Traversal is meaningless to S3, but a
    // key that walks out of its prefix is not something to sign on request.
    if (!key || key.includes('..')) return json(400, { error: 'That is not a file.' });

    try {
      return new Response(null, {
        status: 302,
        headers: { location: await storage.presignGet(key) },
      });
    } catch (error) {
      log.error({ err: error }, 'could not sign a media URL');
      return json(502, { error: 'That picture could not be fetched.' });
    }
  };
}
