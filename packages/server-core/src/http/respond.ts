import type { Log } from '../log.js';

/**
 * One route, served by any framework.
 *
 * A web `Request` in, a `Response` out: what a Next route handler already is,
 * and what `apps/server/src/fetch-route.ts` adapts Fastify to. `ip` is the
 * address the transport worked out (Fastify honours TRUST_PROXY; the hosted
 * adapter trusts only its platform's header), never one read from a header
 * here.
 */
export type RouteHandler = (request: Request, info: RouteInfo) => Promise<Response>;

export interface RouteInfo {
  ip?: string;
  log: Log;
}

export function json(status: number, body: unknown, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  });
}

/** The JSON body, or undefined when there is none or it does not parse. */
export async function readJson(request: Request): Promise<unknown> {
  try {
    const text = await request.text();
    return text ? JSON.parse(text) : undefined;
  } catch {
    return undefined;
  }
}
