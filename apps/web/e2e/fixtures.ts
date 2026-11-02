/**
 * Shared fixtures.
 *
 * Two problems are solved here and nowhere else, so that the specs can read as
 * descriptions of behaviour rather than as set-up scripts.
 *
 * ## 1. Every test owns its data
 *
 * Each test gets an email address and a workspace slug that have never existed
 * before. Nothing is torn down and nothing is reset, so the suite can run
 * twenty times against the same container without a `TRUNCATE` step, and no
 * test can fail because a sibling left a row behind.
 *
 * ## 2. Every test gets its own rate-limit budget
 *
 * The server meters invitation redeem and the setup link at ten attempts per
 * minute *per client IP* (`AUTH_ATTEMPTS_PER_MINUTE`). Every worker here
 * comes from 127.0.0.1, so without intervention a busy run gets a 429 and the
 * failure looks like a broken form. Each test therefore presents its own
 * `X-Forwarded-For`, which is what that limiter keys on. (The sign-in server
 * has its own limits, raised for the suite in `docker-compose.e2e.yml`.)
 *
 * The header is attached only to requests aimed at this app — via an explicit
 * header on the API helpers, and a route handler for requests the browser makes
 * itself. A blanket `extraHTTPHeaders` would attach it to any cross-origin request
 * too, and a CORS preflight rejects a header the server did not list.
 *
 * Trusting a client-supplied address is safe here and only here: the stack is
 * loopback-only, and nothing in the app's authorization path reads it —
 * `TRUST_PROXY` stays off, so Fastify still sees the real socket address.
 */

import { test as base, expect } from '@playwright/test';
import type { APIResponse } from '@playwright/test';
import postgres from 'postgres';
import { createGoTrueAccount, signInContext } from './auth';
import { HOSTED, MIGRATION_DATABASE_URL, WEB_ORIGIN } from './env';

/** Comfortably over the app's twelve-character minimum. */
export const PASSWORD = 'correct-horse-battery-staple';

/**
 * Who this worker is, in the header each edition reads: self-host's limiter
 * reads `x-forwarded-for`; the hosted app trusts only `x-real-ip`, the one
 * Vercel sets, and drops the rest.
 */
function addressHeaders(clientIp: string): Record<string, string> {
  return HOSTED ? { 'x-real-ip': clientIp } : { 'x-forwarded-for': clientIp };
}

export interface Account {
  name: string;
  email: string;
  password: string;
}

export interface Workspace {
  id: string;
  slug: string;
  name: string;
}

export type Database = ReturnType<typeof postgres>;

/**
 * Everything a spec needs to arrange state.
 *
 * Sign-up and sign-in are driven through the real forms in the specs that are
 * *about* sign-up and sign-in. Everywhere else they go through these, because
 * re-testing the login form at the top of every chat test buys nothing and
 * costs a page load each time.
 */
export interface App {
  /**
   * Creates the account in GoTrue, as an admin would, with its address not yet
   * confirmed: it cannot sign in until `verifyEmail`. No email is sent.
   */
  createAccount(account: Account): Promise<void>;
  /** Confirms the address, as opening the confirmation link would. */
  verifyEmail(email: string): Promise<void>;
  /** Signs this page's browser context in: GoTrue's password grant, then the cookie. */
  signIn(account: Account): Promise<void>;
  /** Creates the caller's first workspace and lands the browser inside it. */
  createFirstWorkspace(slug: string): Promise<Workspace>;
  /** An empty document. The body is written collaboratively afterwards. */
  createDocument(workspaceId: string, title: string): Promise<{ id: string; title: string }>;
  /** A channel, and the timeline thread created with it. */
  createChannel(
    workspaceId: string,
    name: string,
    type?: 'public' | 'private',
  ): Promise<{ id: string; name: string | null; slug: string | null }>;
  /**
   * Any procedure, by path.
   *
   * For features whose fixtures are one call and whose UI does not exist yet —
   * scheduled agents, say. A named helper per procedure would be
   * eight lines each to say what this says once, and none of them would be
   * about the behaviour under test.
   */
  call<T>(path: string, input: unknown): Promise<T>;
  /** A message posted through the same procedure the composer calls. */
  sendMessage(
    workspaceId: string,
    channelId: string,
    body: string,
    mentions?: { type: 'user' | 'team'; id: string }[],
  ): Promise<{ id: string }>;
}

/**
 * Type into a field, and prove the page is alive before relying on it.
 *
 * `fill` writes to the DOM and `click` waits for actionability, and neither
 * waits for React to have attached its handlers. In the window before
 * hydration a button is visible, enabled and inert: the click lands, nothing
 * happens, and the failure arrives later as "element(s) not found" about
 * whatever the click was supposed to produce.
 *
 * Every form in this app is controlled, so a typed value only survives if
 * `onChange` ran. Asserting it is therefore a hydration check that costs
 * nothing and does not depend on a timeout being generous enough — which is
 * what the first attempt at these flakes used, and why it did not hold.
 *
 * Three specs had this bug: the provider-key form, the API token form, and the
 * sign-in form. The command palette had it too, in the form of a keyboard
 * shortcut registered by an effect.
 */
/**
 * Click a control that can be on the page before React has hydrated it, until
 * the click takes effect.
 *
 * A server-rendered button is visible and clickable before its handler is
 * attached. A click in that window does nothing, and the next assertion then
 * waits out its timeout for a menu or dialog that was never opened — a flake
 * that only shows on a slow runner. `layouts.spec` and the saved-view test both
 * lost CI runs to it.
 *
 * `settled` must check the immediate effect of the click — `aria-expanded`
 * flipping, a dialog appearing — with a short timeout, not something slower
 * that follows it. For a toggle that is what makes a retry safe: the first
 * click that works ends the loop, so a later click can never close what the
 * earlier one opened.
 */
export async function clickUntil(
  trigger: import('@playwright/test').Locator,
  settled: () => Promise<void>,
  timeout = 20_000,
): Promise<void> {
  await expect(async () => {
    await trigger.click();
    await settled();
  }).toPass({ timeout });
}

export async function fillWhenReady(
  field: import('@playwright/test').Locator,
  value: string,
): Promise<void> {
  await field.fill(value);
  await expect(field).toHaveValue(value);
}

export interface Fixtures {
  /** A unique, never-before-seen account for this test. Not yet created. */
  account: Account;
  /** The same account, created, verified, and signed in on this browser context. */
  signedIn: Account;
  /** A unique workspace slug for this test. */
  slug: string;
  /** This test's private client address, for the rate limiter. */
  clientIp: string;
  app: App;
}

interface WorkerFixtures {
  /**
   * Operator-level database access, for the things only an operator can do
   * (verifying an account, asserting what actually landed).
   *
   * Worker-scoped, and declared here ONLY. Listing it in `Fixtures` as well
   * makes Playwright unable to reconcile the two scopes — the error surfaces as
   * `Type '"worker"' is not assignable to type 'never'`, which points nowhere
   * near the duplicate. Tests still see it: Playwright merges both type
   * parameters.
   */
  db: Database;
}

/** Monotonic within a worker; combined with `workerIndex` to stay unique across them. */
let identities = 0;
let clients = 0;

export const test = base.extend<Fixtures, WorkerFixtures>({
  db: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires the destructuring form.
    async ({}, use) => {
      // One connection per worker. Opening one per test would spend more time
      // negotiating TCP than most of these tests spend in the browser.
      const sql = postgres(MIGRATION_DATABASE_URL, { max: 2, onnotice: () => {} });
      await use(sql);
      await sql.end({ timeout: 5 });
    },
    { scope: 'worker' },
  ],

  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires the destructuring form.
  account: async ({}, use, testInfo) => {
    const unique = `${Date.now().toString(36)}-${testInfo.workerIndex}-${identities++}`;
    await use({
      name: 'Ada Lovelace',
      email: `e2e-${unique}@stoop.test`,
      password: PASSWORD,
    });
  },

  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires the destructuring form.
  slug: async ({}, use, testInfo) => {
    const unique = `${Date.now().toString(36)}${testInfo.workerIndex}${identities}`;
    await use(`acme-${unique}`.toLowerCase().slice(0, 48));
  },

  /**
   * 198.18.0.0/15 is the IANA benchmarking range — it routes nowhere, which is
   * exactly why it is a safe place to invent addresses.
   */
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires the destructuring form.
  clientIp: async ({}, use, testInfo) => {
    const n = testInfo.workerIndex * 512 + (clients++ % 512);
    await use(`198.18.${(n >> 8) & 0xff}.${n & 0xff}`);
  },

  page: async ({ page, clientIp }, use) => {
    // Requests the browser makes on its own — the tRPC batches behind every
    // query, and the auth calls the sign-in form issues.
    await page.route(`${WEB_ORIGIN}/api/**`, async (route) => {
      await route.fallback({
        headers: { ...route.request().headers(), ...addressHeaders(clientIp) },
      });
    });
    await use(page);
  },

  app: async ({ page, db, clientIp }, use) => {
    const post = (path: string, data: unknown): Promise<APIResponse> =>
      page.request.post(path, {
        headers: { origin: WEB_ORIGIN, ...addressHeaders(clientIp) },
        data,
      });

    /** superjson on both ends — the server declares the same transformer. */
    async function trpc<T>(path: string, input: unknown): Promise<T> {
      const response = await post(`/api/trpc/${path}`, { json: input });
      const body = (await response.json()) as {
        result?: { data?: { json?: T } };
        error?: { json?: { message?: string } };
      };

      expect(
        body.error,
        `${path} failed: ${body.error?.json?.message ?? JSON.stringify(body.error)}`,
      ).toBeUndefined();

      return body.result?.data?.json as T;
    }

    await use({
      async createAccount(account) {
        await createGoTrueAccount(page.request, account);
      },

      async verifyEmail(email) {
        // GoTrue's own row; the profile trigger copies the confirmation across.
        const rows = await db`
          update auth.users set email_confirmed_at = now()
           where email = ${email.toLowerCase()} returning id
        `;
        expect(rows.length, `no account for ${email}`).toBe(1);
      },

      async signIn(account) {
        await signInContext(page.context(), account);
      },

      async createFirstWorkspace(slug) {
        const workspace = await trpc<Workspace>('onboarding.createFirstWorkspace', {
          name: 'Acme',
          slug,
        });
        await page.goto(`/w/${workspace.slug}`);
        return workspace;
      },

      createDocument(workspaceId, title) {
        return trpc('document.create', { workspaceId, title });
      },

      call<T>(path: string, input: unknown): Promise<T> {
        return trpc<T>(path, input);
      },

      async createChannel(workspaceId, name, type = 'public') {
        return trpc('channel.create', { workspaceId, name, type });
      },

      async sendMessage(workspaceId, channelId, body, mentions) {
        return trpc('message.send', { workspaceId, channelId, body, mentions: mentions ?? [] });
      },
    });
  },

  signedIn: async ({ app, account }, use) => {
    await app.createAccount(account);
    await app.verifyEmail(account.email);
    await app.signIn(account);
    await use(account);
  },
});

export { expect };
