/**
 * Stoop's edge: the long-lived half of hosted mode.
 *
 *   GET  /health             liveness
 *   GET  /realtime?ws=<id>   WebSocket → that workspace's hub
 *   GET  /collab?room=<w:d>  WebSocket → that document's room (Hocuspocus protocol)
 *   POST /internal/publish   committed events from the app (signed)
 *   POST /internal/ticker    "something is due sooner" from the app (signed)
 *   cron * * * * *           makes sure the ticker's alarm exists
 *
 * Routing only: identity, membership and documents are decided by the app,
 * through tickets it signs and endpoints it serves.
 */

import {
  EDGE_PATHS,
  type RealtimeEvent,
  SIGNATURE_HEADER,
  publishBodySchema,
  readEvent,
  tickerPokeSchema,
  verifyInternalRequest,
} from '@stoop/realtime';

import { appClientFor } from './app-client.js';
import { parseRoom } from './doc/durable.js';
import type { Env } from './env.js';

export { WorkspaceHub } from './hub/durable.js';
export { DocRoomObject } from './doc/durable.js';
export { Ticker } from './ticker.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TICKER_NAME = 'ticker';

/** Must match the second entry of `triggers.crons` in wrangler.jsonc. */
export const KEEP_AWAKE_CRON = '17 3 * * *';
/** Big enough for 200 events; anything larger is not from the app. */
const MAX_INTERNAL_BODY = 2 * 1024 * 1024;

function allowedOrigins(env: Env): string[] {
  return env.APP_ORIGIN.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

/** Cross-site WebSocket hijacking: a page on another site must not ride a user's ticket. */
function originAllowed(request: Request, env: Env): boolean {
  const origin = request.headers.get('origin');
  return origin !== null && allowedOrigins(env).includes(origin);
}

async function readSigned(request: Request, env: Env, path: string): Promise<unknown | null> {
  const length = Number(request.headers.get('content-length') ?? '0');
  if (length > MAX_INTERNAL_BODY) return null;
  const body = await request.text();
  if (body.length > MAX_INTERNAL_BODY) return null;
  const ok = await verifyInternalRequest(
    env.EDGE_INTERNAL_KEY,
    request.headers.get(SIGNATURE_HEADER),
    {
      method: request.method,
      path,
      body,
    },
  );
  if (!ok) return null;
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

async function publish(request: Request, env: Env): Promise<Response> {
  const json = await readSigned(request, env, EDGE_PATHS.publish);
  if (json === null) return new Response('unauthorized', { status: 401 });
  const body = publishBodySchema.safeParse(json);
  if (!body.success) return new Response('bad body', { status: 400 });

  const byWorkspace = new Map<string, RealtimeEvent[]>();
  for (const candidate of body.data.events) {
    const topic = (candidate as { topic?: unknown } | null)?.topic;
    if (typeof topic !== 'string') continue;
    // Re-validated against its own topic: an event naming one workspace on
    // another's topic is dropped here, as it is by the Valkey bus.
    const event = readEvent(topic, JSON.stringify(candidate));
    if (!event) continue;
    const list = byWorkspace.get(event.workspaceId) ?? [];
    list.push(event);
    byWorkspace.set(event.workspaceId, list);
  }

  await Promise.all(
    [...byWorkspace].map(([workspaceId, events]) =>
      env.HUB.get(env.HUB.idFromName(workspaceId)).publish(workspaceId, events),
    ),
  );
  return new Response(null, { status: 204 });
}

async function pokeTicker(request: Request, env: Env): Promise<Response> {
  const json = await readSigned(request, env, EDGE_PATHS.tickerPoke);
  if (json === null) return new Response('unauthorized', { status: 401 });
  const body = tickerPokeSchema.safeParse(json);
  if (!body.success) return new Response('bad body', { status: 400 });
  await env.TICKER.get(env.TICKER.idFromName(TICKER_NAME)).poke(Date.parse(body.data.at));
  return new Response(null, { status: 204 });
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const upgrade = request.headers.get('upgrade')?.toLowerCase() === 'websocket';

    switch (url.pathname) {
      case EDGE_PATHS.health:
        return new Response('ok');

      case EDGE_PATHS.realtime: {
        if (!upgrade) return new Response('expected a WebSocket', { status: 426 });
        if (!originAllowed(request, env)) return new Response('forbidden', { status: 403 });
        const workspaceId = url.searchParams.get('ws');
        if (!workspaceId || !UUID.test(workspaceId))
          return new Response('bad workspace', { status: 400 });
        return env.HUB.get(env.HUB.idFromName(workspaceId.toLowerCase())).fetch(request);
      }

      case EDGE_PATHS.collab: {
        if (!upgrade) return new Response('expected a WebSocket', { status: 426 });
        if (!originAllowed(request, env)) return new Response('forbidden', { status: 403 });
        const room = url.searchParams.get('room');
        if (!parseRoom(room) || !room) return new Response('bad room', { status: 400 });
        return env.DOCS.get(env.DOCS.idFromName(room.toLowerCase())).fetch(request);
      }

      case EDGE_PATHS.publish:
        return request.method === 'POST'
          ? publish(request, env)
          : new Response(null, { status: 405 });

      case EDGE_PATHS.tickerPoke:
        return request.method === 'POST'
          ? pokeTicker(request, env)
          : new Response(null, { status: 405 });

      default:
        return new Response('not found', { status: 404 });
    }
  },

  async scheduled(controller, env, ctx): Promise<void> {
    if (controller.cron === KEEP_AWAKE_CRON) {
      // once a day: a real query, so the free Supabase project never pauses for inactivity
      ctx.waitUntil(
        appClientFor(env)
          .keepAwake()
          .catch((error: unknown) => console.warn('keep-awake failed', String(error))),
      );
      return;
    }
    ctx.waitUntil(env.TICKER.get(env.TICKER.idFromName(TICKER_NAME)).ensure());
  },
} satisfies ExportedHandler<Env>;
