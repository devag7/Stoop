import httpProxy from '@fastify/http-proxy';
import type { SignInOptions } from '@stoop/server-core';
import type { FastifyInstance } from 'fastify';

/** Where browsers reach GoTrue on a self-hosted install. */
export const AUTH_PROXY_PREFIX = '/auth/v1';

/**
 * The header GoTrue rate-limits on (GOTRUE_RATE_LIMIT_HEADER).
 *
 * Without it every request reaches GoTrue from this server's address, and one
 * person guessing passwords would spend everybody's budget. It carries the
 * address Fastify worked out, which honours TRUST_PROXY, and replaces anything
 * the caller sent under the same name: a header a client can set is not a
 * client address.
 */
export const CLIENT_IP_HEADER = 'x-stoop-client-ip';

/**
 * Proxy `APP_URL/auth/v1/*` to a self-hosted GoTrue.
 *
 * Everything but `/admin`: those endpoints manage every account with a
 * service-role token, and only this server needs them, which it reaches at
 * the internal address. GoTrue would refuse a caller without that token
 * anyway; not routing them at all means a leaked token is not enough from
 * outside. Cookies are not forwarded either, since GoTrue reads none and they
 * are the user's Stoop session.
 */
/** `GET /api/sign-in/options`. */
export function registerSignInOptions(app: FastifyInstance, options: SignInOptions): void {
  app.get('/api/sign-in/options', async (_request, reply) => {
    return reply.header('cache-control', 'no-store').send(options);
  });
}

export async function registerAuthProxy(app: FastifyInstance, internalUrl: string): Promise<void> {
  await app.register(httpProxy, {
    upstream: internalUrl,
    prefix: AUTH_PROXY_PREFIX,
    rewritePrefix: '',
    http2: false,
    async preHandler(request, reply) {
      if (isAdminPath(request.url)) {
        return reply.status(404).send({ error: 'Not found.' });
      }
    },
    replyOptions: {
      rewriteRequestHeaders(request, headers) {
        const { cookie: _cookie, [CLIENT_IP_HEADER]: _spoofed, ...rest } = headers;
        return { ...rest, [CLIENT_IP_HEADER]: request.ip };
      },
    },
  });
}

/**
 * Whether a proxied URL names GoTrue's admin API, however it is spelled:
 * percent-encoded, with doubled slashes, dot segments or in another case. A
 * path that does not decode is treated as admin, since nothing legitimate
 * sends one.
 */
export function isAdminPath(url: string): boolean {
  const raw = (url.split('?')[0] ?? '').slice(AUTH_PROXY_PREFIX.length);
  let path: string;
  try {
    const collapsed = `/${decodeURIComponent(raw)}`.replace(/\/{2,}/g, '/');
    // Resolves `..` and `.` the way a server would before routing.
    path = new URL(`http://gotrue${collapsed}`).pathname;
  } catch {
    return true;
  }
  return /^\/admin(\/|$)/i.test(path);
}
