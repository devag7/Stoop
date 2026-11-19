import { type IncomingHttpHeaders, type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  type Services,
  envSchema,
  signInFromEnv,
  signInOptions,
  signInOptionsRoute,
} from '@stoop/server-core';
import { mountRoute } from './fetch-route.js';
import { CLIENT_IP_HEADER, isAdminPath, registerAuthProxy } from './sign-in.js';

/** The least a valid environment needs, so each case varies only sign-in. */
const BASE = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  ENCRYPTION_MASTER_KEY: 'e'.repeat(32),
  S3_ACCESS_KEY_ID: 'a',
  S3_SECRET_ACCESS_KEY: 's',
};
const SECRET = 'j'.repeat(40);

describe('choosing how people sign in', () => {
  const parse = (extra: Record<string, string>) => envSchema.safeParse({ ...BASE, ...extra });

  it('runs with no sign-in server when nothing is set, and treats empty settings as unset', () => {
    const env = parse({ AUTH_JWT_SECRET: '', AUTH_INTERNAL_URL: '', SUPABASE_URL: '' });
    expect(env.success).toBe(true);
    expect(env.success && signInFromEnv(env.data)).toBeNull();
  });

  it('picks a self-hosted GoTrue, checking tokens as issued by APP_URL/auth/v1', () => {
    const env = parse({ AUTH_JWT_SECRET: SECRET, AUTH_INTERNAL_URL: 'http://auth:9999' });
    expect(env.success).toBe(true);
    const signIn = env.success ? signInFromEnv(env.data) : null;
    expect(signIn).toMatchObject({ kind: 'self-host', internalUrl: 'http://auth:9999' });
  });

  it('picks hosted Supabase', () => {
    const env = parse({
      SUPABASE_URL: 'https://abcd.supabase.co',
      SUPABASE_SECRET_KEY: 'sb_secret_x',
    });
    expect(env.success && signInFromEnv(env.data)).toMatchObject({ kind: 'hosted' });
  });

  it('refuses half of either shape, both at once, and a short secret', () => {
    const failures: Record<string, string>[] = [
      { AUTH_JWT_SECRET: SECRET },
      { AUTH_INTERNAL_URL: 'http://auth:9999' },
      { SUPABASE_URL: 'https://abcd.supabase.co' },
      {
        AUTH_JWT_SECRET: SECRET,
        AUTH_INTERNAL_URL: 'http://auth:9999',
        SUPABASE_URL: 'https://abcd.supabase.co',
        SUPABASE_SECRET_KEY: 'k',
      },
      { AUTH_JWT_SECRET: 'short', AUTH_INTERNAL_URL: 'http://auth:9999' },
    ];
    for (const extra of failures) expect(parse(extra).success, JSON.stringify(extra)).toBe(false);
  });
});

describe('the admin path check', () => {
  it('catches the admin API however it is written', () => {
    for (const url of [
      '/auth/v1/admin/users',
      '/auth/v1/admin',
      '/auth/v1/Admin/users',
      '/auth/v1//admin/users',
      '/auth/v1/%61dmin/users',
      '/auth/v1/settings/../admin/users',
      '/auth/v1/user/%2e%2e/admin/users',
      '/auth/v1/%E0%A4%A',
    ]) {
      expect(isAdminPath(url), url).toBe(true);
    }
  });

  it('lets everything a browser needs through', () => {
    for (const url of [
      '/auth/v1/token?grant_type=password',
      '/auth/v1/settings',
      '/auth/v1/verify?type=signup&redirect_to=/admin',
      '/auth/v1/user',
      '/auth/v1/administrators',
    ]) {
      expect(isAdminPath(url), url).toBe(false);
    }
  });
});

describe('the /auth/v1 proxy', () => {
  /** What the stand-in GoTrue last received. */
  let seen: { method: string; url: string; headers: IncomingHttpHeaders; body: string } | null;
  let upstream: Server;
  let app: FastifyInstance;

  beforeAll(async () => {
    upstream = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        seen = {
          method: request.method ?? '',
          url: request.url ?? '',
          headers: request.headers,
          body,
        };
        // Redirects must reach the browser as they are, not be followed here.
        if (request.url?.startsWith('/verify')) {
          response.writeHead(303, { location: 'http://localhost:3000/auth/confirm#done' });
          response.end();
          return;
        }
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{"ok":true}');
      });
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const { port } = upstream.address() as AddressInfo;

    app = Fastify();
    await registerAuthProxy(app, `http://127.0.0.1:${port}`);
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await new Promise<void>((resolve) => upstream?.close(() => resolve()));
  });

  beforeEach(() => {
    seen = null;
  });

  it('forwards to GoTrue without the prefix, with the query string', async () => {
    const response = await app.inject({ method: 'GET', url: '/auth/v1/settings?x=1' });
    expect(response.statusCode).toBe(200);
    expect(seen?.url).toBe('/settings?x=1');
  });

  it('sends the caller address it worked out, never one the caller supplied, and no cookies', async () => {
    await app.inject({
      method: 'GET',
      url: '/auth/v1/user',
      remoteAddress: '203.0.113.7',
      headers: { [CLIENT_IP_HEADER]: '198.51.100.1', cookie: 'sb-stoop-auth-token=secret' },
    });
    expect(seen?.headers[CLIENT_IP_HEADER]).toBe('203.0.113.7');
    expect(seen?.headers.cookie).toBeUndefined();
  });

  it('passes a form body through untouched', async () => {
    await app.inject({
      method: 'POST',
      url: '/auth/v1/token?grant_type=password',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'email=a%40b.test&password=x',
    });
    expect(seen?.method).toBe('POST');
    expect(seen?.body).toBe('email=a%40b.test&password=x');
  });

  it('hands GoTrue redirects back to the browser rather than following them', async () => {
    const response = await app.inject({ method: 'GET', url: '/auth/v1/verify?token=t' });
    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe('http://localhost:3000/auth/confirm#done');
  });

  it('never reaches the admin API', async () => {
    const response = await app.inject({ method: 'GET', url: '/auth/v1/%61dmin/users' });
    expect(response.statusCode).toBe(404);
    expect(seen).toBeNull();
  });
});

describe('what the sign-in screens may offer', () => {
  const parse = (extra: Record<string, string>) => {
    const env = envSchema.safeParse({ ...BASE, ...extra });
    if (!env.success) throw new Error('bad test environment');
    return signInFromEnv(env.data);
  };
  const selfHost = () => parse({ AUTH_JWT_SECRET: SECRET, AUTH_INTERNAL_URL: 'http://auth:9999' });

  it('offers email only when a self-hosted install has SMTP', () => {
    expect(signInOptions(selfHost(), true)).toEqual({ email: true });
    expect(signInOptions(selfHost(), false)).toEqual({ email: false });
  });

  it('always offers email on hosted Supabase, and never without a sign-in server', () => {
    const hosted = parse({ SUPABASE_URL: 'https://abcd.supabase.co', SUPABASE_SECRET_KEY: 'k' });
    expect(signInOptions(hosted, false)).toEqual({ email: true });
    expect(signInOptions(null, true)).toEqual({ email: false });
  });

  it('answers anyone, uncached, through the shared route', async () => {
    // Also the adapter's test: status, headers and body all have to survive the
    // trip from a web Response back out through Fastify.
    const hosted = parse({ SUPABASE_URL: 'https://abcd.supabase.co', SUPABASE_SECRET_KEY: 'k' });
    const app = Fastify();
    mountRoute(
      app,
      'GET',
      '/api/sign-in/options',
      signInOptionsRoute({ signIn: hosted } as unknown as Services),
    );
    const response = await app.inject({ method: 'GET', url: '/api/sign-in/options' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ email: true });
    expect(response.headers['cache-control']).toBe('no-store');
    await app.close();
  });
});
