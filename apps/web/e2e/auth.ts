import { createHmac } from 'node:crypto';

import type { APIRequestContext, Browser, BrowserContext, Cookie } from '@playwright/test';
import { expect } from '@playwright/test';
import { createChunks, stringToBase64URL } from '@supabase/ssr';

import { API_ORIGIN, AUTH_JWT_SECRET, GOTRUE_URL, MAILPIT_URL, WEB_ORIGIN } from './env';

/**
 * Accounts and sessions on the suite's GoTrue.
 *
 * The specs about signing up and signing in drive the real forms. Everything
 * else arranges an account and a session here, the way the browser would end
 * up with one: GoTrue's password grant through the app's own `/auth/v1`, then
 * the cookie `@supabase/ssr` writes (`sb-stoop-auth-token`, split into `.0`,
 * `.1`… once it is longer than a browser keeps in one cookie).
 */

export const AUTH_COOKIE = 'sb-stoop-auth-token';

/** A short-lived service-role token for GoTrue's admin API. Test stack only. */
export function serviceToken(): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const head = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
    role: 'service_role',
    iat: now,
    exp: now + 300,
  })}`;
  return `${head}.${createHmac('sha256', AUTH_JWT_SECRET).update(head).digest('base64url')}`;
}

/** An account, unconfirmed unless asked, as an admin would create it. No email is sent. */
export async function createGoTrueAccount(
  request: APIRequestContext,
  account: { name: string; email: string; password: string },
  options: { confirmed?: boolean } = {},
): Promise<string> {
  const response = await request.post(`${GOTRUE_URL}/admin/users`, {
    headers: { authorization: `Bearer ${serviceToken()}` },
    data: {
      email: account.email,
      password: account.password,
      email_confirm: options.confirmed ?? false,
      user_metadata: { name: account.name },
    },
  });
  expect(
    response.ok(),
    `creating ${account.email} failed: ${response.status()} ${await response.text()}`,
  ).toBeTruthy();
  return ((await response.json()) as { id: string }).id;
}

/** The session cookies a browser would hold after signing in. */
export async function sessionCookies(
  request: APIRequestContext,
  account: { email: string; password: string },
): Promise<{ name: string; value: string; url: string }[]> {
  const response = await request.post(`${WEB_ORIGIN}/auth/v1/token?grant_type=password`, {
    data: { email: account.email, password: account.password },
  });
  expect(
    response.ok(),
    `sign-in for ${account.email} failed: ${response.status()} ${await response.text()}`,
  ).toBeTruthy();
  const session = await response.text();
  return createChunks(AUTH_COOKIE, `base64-${stringToBase64URL(session)}`).map(
    ({ name, value }) => ({
      name,
      value,
      url: WEB_ORIGIN,
    }),
  );
}

/** Signs a browser context in as `account`. */
export async function signInContext(
  context: BrowserContext,
  account: { email: string; password: string },
): Promise<void> {
  await context.addCookies(await sessionCookies(context.request, account));
}

/**
 * The newest email to `to` that Mailpit has caught, as plain text. Polls,
 * because GoTrue sends after it has answered the request that caused it.
 */
export async function latestEmail(
  request: APIRequestContext,
  to: string,
  options: {
    /**
     * Only mail that arrived after this moment (ms since the epoch). Mailpit
     * is never emptied, so a second email to the same address would otherwise
     * be answered with the first.
     */
    after?: number;
    /** Only mail with exactly this subject. */
    subject?: string;
    timeoutMs?: number;
  } = {},
): Promise<{ subject: string; text: string }> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const newest = (await emailsTo(request, to)).find(
      (message) =>
        (options.after === undefined || Date.parse(message.Created) >= options.after - 250) &&
        (options.subject === undefined || message.Subject === options.subject),
    );
    if (newest) {
      const message = await request.get(`${MAILPIT_URL}/api/v1/message/${newest.ID}`);
      const body = (await message.json()) as { Text: string };
      return { subject: newest.Subject, text: body.Text };
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`no email to ${to} arrived within ${timeoutMs} ms`);
}

/**
 * Every email Mailpit holds for exactly `to`, newest first.
 *
 * Mailpit's `to:` search matches part of an address, so a search for
 * `ada@x.test` also returns mail to `moved-ada@x.test`. The address-change
 * test sends to both, and picked the wrong one whenever it arrived last (it
 * passed or failed by arrival order until Oct 30). Filtered here to the exact
 * recipient.
 */
export async function emailsTo(
  request: APIRequestContext,
  to: string,
): Promise<{ ID: string; Subject: string; Created: string }[]> {
  const search = await request.get(
    `${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`,
  );
  const found = (await search.json()) as {
    messages?: { ID: string; Subject: string; Created: string; To?: { Address: string }[] }[];
  };
  const wanted = to.toLowerCase();
  return (found.messages ?? []).filter((message) =>
    (message.To ?? []).some((recipient) => recipient.Address.toLowerCase() === wanted),
  );
}

/**
 * Whether these cookies can still open a live connection. The server asks the
 * sign-in server's own records before it opens a socket, so this is how a test
 * sees a session that has been ended elsewhere (sign-out, a password change).
 */
export async function socketOpens(browser: Browser, cookies: Cookie[]): Promise<boolean> {
  const context = await browser.newContext({ baseURL: WEB_ORIGIN });
  await context.addCookies(cookies);
  const page = await context.newPage();
  await page.goto('/sign-in');
  const opened = await page.evaluate(
    (url) =>
      new Promise<boolean>((resolve) => {
        const socket = new WebSocket(url);
        socket.onopen = () => {
          socket.close();
          resolve(true);
        };
        socket.onerror = () => resolve(false);
        setTimeout(() => resolve(false), 10_000);
      }),
    `${API_ORIGIN.replace(/^http/, 'ws')}/api/realtime`,
  );
  await context.close();
  return opened;
}

/** The status the sign-in server gives a password grant: 200 signs in, 400 is refused. */
export async function passwordGrant(
  request: APIRequestContext,
  account: { email: string; password: string },
): Promise<number> {
  const response = await request.post(`${WEB_ORIGIN}/auth/v1/token?grant_type=password`, {
    data: { email: account.email, password: account.password },
  });
  return response.status();
}

/** The first link in an email that goes through the sign-in server's /verify. */
export function verifyLink(text: string): string {
  const link = text.match(/https?:\/\/\S+\/auth\/v1\/verify\S+/)?.[0];
  if (!link) throw new Error(`no confirmation link in:\n${text}`);
  // Plain-text mail may wrap the address in brackets or end it with punctuation.
  return link.replace(/[)>\].,]+$/, '').replaceAll('&amp;', '&');
}
