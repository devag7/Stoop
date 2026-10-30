import type { RouteHandler } from '@stoop/server-core';
import type { FastifyInstance } from 'fastify';

/**
 * Serve a shared route handler from Fastify.
 *
 * The handlers in `@stoop/server-core` take a web `Request` and return a
 * `Response`, which is what a Next route handler is on Vercel. Self-host keeps
 * Fastify, so this turns one into the other: the route logic exists once, and
 * only the plumbing differs.
 *
 * `request.ip` is Fastify's, which honours TRUST_PROXY.
 */
export function mountRoute(
  app: FastifyInstance,
  method: 'GET' | 'POST',
  url: string,
  handler: RouteHandler,
): void {
  app.route({
    method,
    url,
    handler: async (request, reply) => {
      const response = await handler(toWebRequest(request.raw, request.body), {
        ip: request.ip,
        log: request.log,
      });
      reply.status(response.status);
      response.headers.forEach((value, key) => {
        reply.header(key, value);
      });
      return reply.send(Buffer.from(await response.arrayBuffer()));
    },
  });
}

/**
 * Adapt a Node request into a web `Request`.
 *
 * The body, when Fastify has already parsed one, is serialised again, so a
 * handler reads it the way it would on any other host.
 */
export function toWebRequest(
  req: { method?: string; url?: string; headers: NodeJS.Dict<string | string[]> },
  body?: unknown,
): Request {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) for (const v of value) headers.append(key, v);
    else if (value !== undefined) headers.set(key, value);
  }

  const host = headers.get('host') ?? 'localhost';
  const proto = headers.get('x-forwarded-proto') ?? 'http';
  const url = new URL(req.url ?? '/', `${proto}://${host}`);
  const method = req.method ?? 'GET';

  return new Request(url, {
    method,
    headers,
    body:
      method === 'GET' || method === 'HEAD' || body == null
        ? undefined
        : typeof body === 'string'
          ? body
          : JSON.stringify(body),
  });
}
