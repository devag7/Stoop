import { createHmac, randomUUID } from 'node:crypto';

import { AUTH_JWT_SECRET, GOTRUE_URL } from '../env';
import { expect, test } from '../fixtures';

/**
 * Supabase Auth through the real server: GoTrue reached at the app's own
 * address, and its session accepted by the API.
 *
 * At the HTTP level on purpose. The pages still decide "signed in" through
 * better-auth until the web client switches over, so what this proves is the
 * server half: the `/auth/v1` proxy (through Next's rewrite to the API process,
 * as in development), and a GoTrue session cookie authenticating a procedure.
 */

const PASSWORD = 'a-long-enough-password';

/** A short-lived service-role token, as the server mints one. Test stack only. */
function serviceToken(): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const head = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ role: 'service_role', iat: now, exp: now + 300 })}`;
  return `${head}.${createHmac('sha256', AUTH_JWT_SECRET).update(head).digest('base64url')}`;
}

test.describe('Supabase sign-in, server side', () => {
  test('GoTrue answers at the app address, without its admin API', async ({ request }) => {
    const settings = await request.get('/auth/v1/settings');
    expect(settings.status()).toBe(200);
    expect(await settings.json()).toHaveProperty('external');

    const admin = await request.get('/auth/v1/admin/users', {
      headers: { authorization: `Bearer ${serviceToken()}` },
    });
    expect(admin.status()).toBe(404);
  });

  test('a GoTrue session cookie signs in to the API', async ({ request, playwright }) => {
    const email = `supabase-${randomUUID().slice(0, 8)}@example.test`;
    const created = await request.post(`${GOTRUE_URL}/admin/users`, {
      headers: { authorization: `Bearer ${serviceToken()}` },
      data: { email, password: PASSWORD, email_confirm: true, user_metadata: { name: 'Grace' } },
    });
    expect(created.status()).toBe(200);
    const { id } = (await created.json()) as { id: string };

    try {
      // Through the proxy, as a browser would.
      const signIn = await request.post('/auth/v1/token?grant_type=password', {
        data: { email, password: PASSWORD },
      });
      expect(signIn.status()).toBe(200);
      const session = await signIn.json();

      // The cookie `@supabase/ssr` writes, under Stoop's fixed name.
      const cookie = `sb-stoop-auth-token=base64-${Buffer.from(JSON.stringify(session)).toString('base64url')}`;
      const me = await request.get('/api/trpc/user.me', { headers: { cookie } });
      expect(me.status()).toBe(200);
      expect((await me.json()).result.data.json).toMatchObject({ id, email, name: 'Grace' });

      // And nothing without it.
      const anonymous = await playwright.request.newContext({
        baseURL: test.info().project.use.baseURL,
      });
      const refused = await anonymous.get('/api/trpc/user.me');
      expect(refused.status()).toBe(401);
      await anonymous.dispose();
    } finally {
      await request.delete(`${GOTRUE_URL}/admin/users/${id}`, {
        headers: { authorization: `Bearer ${serviceToken()}` },
      });
    }
  });
});
