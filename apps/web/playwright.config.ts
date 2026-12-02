import { defineConfig, devices } from '@playwright/test';
import {
  API_ORIGIN,
  COMPOSE_FILE,
  MIGRATION_DATABASE_URL,
  NEXT_DIST_DIR,
  REPO_ROOT,
  USING_EXTERNAL_DATABASE,
  WEB_ORIGIN,
  WEB_PORT,
  composeEnvironment,
  serverEnvironment,
} from './e2e/env';

/**
 * End-to-end configuration.
 *
 * `pnpm test:e2e` is one command: `globalSetup` starts Postgres, Valkey and
 * MinIO and applies the migrations, and the two `webServer` entries below start
 * the API and the web app. Nothing has to be running first, and — see
 * `e2e/global-setup.ts` — nothing is skipped when something is missing.
 *
 * ## Two servers, because that is the shape of the app
 *
 * `apps/server` is the Fastify process that owns tRPC and proxies the sign-in
 * server;
 * `apps/web` is Next, which forwards `/api/*` to it through the rewrites in
 * `next.config.ts`. Testing against one merged origin would be testing a
 * topology that does not exist.
 *
 * The web server runs `next dev --turbopack` (the same command as `pnpm dev`) rather than
 * `next start` on purpose: the suite
 * must not require a production build to have happened first, and it must not
 * be silently exercising a `.next` somebody built three commits ago.
 */

const isCI = Boolean(process.env.CI);

export default defineConfig({
  testDir: './e2e/specs',

  /**
   * Generous, and deliberately so: the first test through a route pays for
   * Next compiling it on demand. Web-first assertions have their own five-second
   * budget, so a genuinely stuck test still fails in seconds — this ceiling only
   * catches the cold-compile case.
   */
  timeout: 60_000,
  expect: { timeout: 15_000 },

  fullyParallel: true,
  forbidOnly: isCI,

  /**
   * One retry, and only on CI.
   *
   * Locally a flake should be seen, not papered over. On CI a single retry buys
   * the trace and screenshot that make the flake diagnosable, which is what the
   * artefact settings below are for.
   */
  retries: isCI ? 1 : 0,

  /**
   * Sign-in and sign-up are rate limited to ten attempts per minute per client
   * IP (`RATE_LIMITS.authAttemptsPerMinute`), and every worker here shares
   * 127.0.0.1. The fixtures give each test its own `X-Forwarded-For` so tests
   * get their own bucket rather than queueing behind each other's sign-ins —
   * see `e2e/fixtures.ts`. Two workers keeps the load honest anyway.
   */
  workers: isCI ? 2 : 4,

  reporter: isCI ? [['github'], ['html', { open: 'never' }]] : [['list']],

  use: {
    baseURL: WEB_ORIGIN,
    // Artefacts on the retry only. Tracing every green test costs seconds per
    // spec and produces a directory nobody opens.
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'off',
  },

  /**
   * Chromium only.
   *
   * Firefox and WebKit would triple the CI bill to re-test the same tRPC calls
   * through the same React. The bugs this suite exists to catch — a broken
   * redirect, an unwired mutation, a board that does not persist — are not
   * browser-specific. Add a browser when there is a rendering guarantee worth
   * paying for.
   */
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
      // Huddles have their own project below, because the flags it needs
      // change how every other test's browser behaves.
      testIgnore: [/huddle\.spec\.ts/, /mobile.*\.spec\.ts/],
    },
    {
      /**
       * A phone: Pixel 7 size, touch, no hover, Android Chrome's user agent.
       *
       * Its own project because a phone is a different product surface, not
       * a smaller window: there is no hover, the panels cover the page, and
       * Back means "close this". Only the `mobile*.spec.ts` files run here.
       */
      name: 'mobile-chrome',
      testMatch: /mobile.*\.spec\.ts/,
      use: { ...devices['Pixel 7'] },
    },
    {
      /**
       * Huddles, with a synthetic microphone.
       *
       * Three flags, and each one replaces a thing a person would otherwise
       * have to do: `--use-fake-device-for-media-stream` supplies a tone
       * instead of a microphone, `--use-fake-ui-for-media-stream` grants the
       * permission prompt, and `--autoplay-policy` lets the received audio play
       * without a click.
       *
       * The device flag is the one to get right. With only the UI flag the
       * prompt is auto-granted and there is no device behind it, so
       * `getUserMedia` neither resolves nor rejects — it simply never returns,
       * which presents as a Join button that does nothing at all.
       *
       * Deliberately a second project rather than a flag on the first. A fake
       * capture device is a global change to the browser, and a suite where
       * every test silently runs with one is a suite that cannot tell you what
       * happens with a real one.
       */
      name: 'chromium-media',
      // Anchored: `mobile-huddle.spec.ts` belongs to the phone project.
      testMatch: /(^|\/)huddle\.spec\.ts$/,
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: [
            '--use-fake-device-for-media-stream',
            '--use-fake-ui-for-media-stream',
            '--autoplay-policy=no-user-gesture-required',
          ],
        },
      },
    },
  ],

  globalSetup: './e2e/global-setup.ts',

  webServer: [
    {
      name: 'api',
      /**
       * The stack script runs first, in the same command, because Playwright
       * starts `webServer` entries *before* `globalSetup` — and this server's
       * readiness probe touches Postgres, so the database has to exist by the
       * time it boots. `globalSetup` then asserts the result rather than
       * producing it.
       */
      command: 'node apps/web/e2e/stack.mjs && node apps/server/dist/index.js',
      cwd: REPO_ROOT,
      url: `${API_ORIGIN}/api/health`,
      env: {
        ...serverEnvironment(),
        ...composeEnvironment(),
        E2E_MIGRATION_DATABASE_URL: MIGRATION_DATABASE_URL,
        // Unset when the caller supplied their own database: their stack,
        // their lifecycle, and `docker compose` has no business touching it.
        ...(USING_EXTERNAL_DATABASE ? {} : { E2E_COMPOSE_FILE: COMPOSE_FILE }),
      },
      reuseExistingServer: !isCI,
      stdout: 'pipe',
      stderr: 'pipe',
      // Generous: a cold `docker compose up --wait` pulling images is the
      // slowest thing that can legitimately happen here.
      timeout: 300_000,
    },
    {
      name: 'web',
      command: `pnpm exec next dev --turbopack --port ${WEB_PORT}`,
      url: WEB_ORIGIN,
      env: {
        ...serverEnvironment(),
        PORT: String(WEB_PORT),
        // Installs the `/api/trpc`, `/auth/v1` and other rewrites in next.config.ts.
        STOOP_API_ORIGIN: API_ORIGIN,
        // Its own build directory, so an e2e run and a `pnpm dev` in the same
        // checkout do not overwrite each other's `.next` manifests.
        NEXT_DIST_DIR,
      },
      reuseExistingServer: !isCI,
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 120_000,
    },
  ],
});
