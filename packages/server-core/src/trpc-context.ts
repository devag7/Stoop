import type { Context } from '@stoop/api';
import { resolveActor } from '@stoop/auth';

import type { Log } from './log.js';
import type { Services } from './services.js';

/**
 * The tRPC context for one request, whichever adapter is serving it.
 *
 * Self-host runs Fastify's tRPC adapter and the hosted route handler runs the
 * fetch adapter. Both go through the same core in tRPC 11, and both build their
 * context here, so a procedure sees the same thing on either.
 */
export async function createRequestContext(
  services: Services,
  request: Request,
  log: Log,
): Promise<Context> {
  const resolved = await resolveActor(request, services.identity);
  return {
    db: services.db,
    session: resolved.session,
    actor: resolved.actor,
    request: resolved.request,
    ...(services.bus ? { bus: services.bus } : {}),
    ...(services.storage ? { storage: services.storage } : {}),
    secrets: services.secrets,
    ai: services.ai,
    limits: services.limits,
    ...(services.mailer ? { mailer: services.mailer } : {}),
    ...(services.tickets ? { tickets: services.tickets } : {}),
    ...(services.wake ? { wake: services.wake } : {}),
    appUrl: services.env.APP_URL,
    log,
    observed: {},
  };
}

/**
 * Hand the client the workspace's write counter.
 *
 * This is the client half of "never a stale read after your own write". A
 * client remembers the highest value it has seen; a live event at or below it
 * is the echo of its own optimistic update, and a query response carrying a
 * lower one is a snapshot from before its write, to be refetched rather than
 * rendered.
 *
 * It rides on a header rather than in the body on purpose: wrapping every
 * procedure's output in `{ data, seq }` would change the return type of all of
 * them to carry a number that belongs to the transport. A batched request
 * reports the highest counter any call in it observed.
 */
export function trpcResponseMeta({ ctx }: { ctx?: Context }): {
  headers?: Record<string, string>;
} {
  const seq = ctx?.observed?.seq;
  if (seq === undefined) return {};
  return { headers: { 'x-stoop-seq': String(seq) } };
}

/** Internal errors are logged; everything a caller caused is theirs to read. */
export function trpcErrorLogger(log: Log) {
  return ({ error, path }: { error: { code: string }; path?: string }): void => {
    if (error.code === 'INTERNAL_SERVER_ERROR') {
      log.error({ err: error, path }, 'unhandled procedure error');
    }
  };
}
