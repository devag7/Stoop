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
  };
}

/** Internal errors are logged; everything a caller caused is theirs to read. */
export function trpcErrorLogger(log: Log) {
  return ({ error, path }: { error: { code: string }; path?: string }): void => {
    if (error.code === 'INTERNAL_SERVER_ERROR') {
      log.error({ err: error, path }, 'unhandled procedure error');
    }
  };
}
