import httpProxy from '@fastify/http-proxy';
import {
  type SupabaseCookieReader,
  createSupabaseVerifier,
  supabaseCookieReader,
} from '@stoop/auth';
import { type GoTrueAdmin, createGoTrueAdmin, serviceRoleToken } from '@stoop/db';
import type { FastifyInstance } from 'fastify';

import type { Env } from './env.js';

/**
 * Sign-in through Supabase Auth (GoTrue): which kind, and the parts of it this
 * server runs.
 *
 * Two shapes, chosen by the environment (see `env.ts`):
 *
 *   - self-hosted: GoTrue runs beside the app. Browsers reach it at
 *     `APP_URL/auth/v1`, which this server proxies, so the install keeps one
 *     public address and one TLS certificate. Tokens are HS256 under a secret
 *     the two share.
 *   - hosted: Supabase's own project. Browsers talk to it directly, and tokens
 *     are checked against the project's published keys.
 *
 * Neither, while better-auth still signs people in: the server behaves exactly
 * as before.
 */

export type SignIn =
  | {
      kind: 'self-host';
      /** GoTrue's own address, for the proxy and account administration. */
      internalUrl: string;
      jwtSecret: string;
      readCookie: SupabaseCookieReader;
      /** Account administration (invitations, the seed): never exposed to browsers. */
      admin: GoTrueAdmin;
    }
  | {
      kind: 'hosted';
      url: string;
      secretKey: string;
      readCookie: SupabaseCookieReader;
      admin: GoTrueAdmin;
    };

export function signInFromEnv(env: Env): SignIn | null {
  if (env.AUTH_JWT_SECRET && env.AUTH_INTERNAL_URL) {
    const jwtSecret = env.AUTH_JWT_SECRET;
    return {
      kind: 'self-host',
      internalUrl: env.AUTH_INTERNAL_URL,
      jwtSecret: env.AUTH_JWT_SECRET,
      // GoTrue issues tokens as APP_URL/auth/v1 (GOTRUE_JWT_ISSUER), which is
      // where browsers reach it through the proxy below.
      readCookie: supabaseCookieReader(
        createSupabaseVerifier({ supabaseUrl: env.APP_URL, jwtSecret: env.AUTH_JWT_SECRET }),
      ),
      admin: createGoTrueAdmin({
        url: env.AUTH_INTERNAL_URL,
        token: () => serviceRoleToken(jwtSecret),
      }),
    };
  }
  if (env.SUPABASE_URL && env.SUPABASE_SECRET_KEY) {
    const secretKey = env.SUPABASE_SECRET_KEY;
    return {
      kind: 'hosted',
      url: env.SUPABASE_URL,
      secretKey: env.SUPABASE_SECRET_KEY,
      readCookie: supabaseCookieReader(createSupabaseVerifier({ supabaseUrl: env.SUPABASE_URL })),
      // Supabase's gateway takes the secret key as both apikey and bearer.
      admin: createGoTrueAdmin({
        url: `${env.SUPABASE_URL.replace(/\/+$/, '')}/auth/v1`,
        token: () => secretKey,
        apikey: secretKey,
      }),
    };
  }
  return null;
}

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
/** What the sign-in screens may offer. Public: it says nothing about any account. */
export interface SignInOptions {
  /**
   * Whether the sign-in server can send email: sign-in links, password resets
   * and address changes. Self-hosted, that is exactly when SMTP is set up,
   * which is when `infra/auth/entrypoint.sh` gives GoTrue a mail server too.
   * Hosted Supabase always can.
   */
  email: boolean;
}

export function signInOptions(signIn: SignIn | null, smtpConfigured: boolean): SignInOptions {
  if (signIn?.kind === 'hosted') return { email: true };
  return { email: signIn?.kind === 'self-host' && smtpConfigured };
}

/** `GET /api/sign-in/options`. Not under `/api/auth`, which is better-auth's until it goes. */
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
