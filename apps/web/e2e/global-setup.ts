/**
 * The guarantee that this suite cannot pass without a database.
 *
 * ## The decision this file encodes
 *
 * These tests need a real Postgres with the real migrations applied, and there
 * were three plausible ways to deal with that:
 *
 *   (a) start containers and migrate,
 *   (b) let every test `test.skip()` when `E2E_DATABASE_URL` is unset,
 *   (c) something better.
 *
 * The answer is (a) for the mechanics — `e2e/stack.mjs` starts the compose
 * stack and applies the migrations as the first half of the API server's
 * command — plus this file, which is the (c) part: **an assertion that refuses
 * to run rather than a check that skips.**
 *
 * (b) was rejected outright. A skipped suite is a green suite. Rename a CI
 * service or fumble a secret and from that day on every pull request reports
 * "13 skipped" in a colour nobody reads, while sign-in silently rots. A test
 * harness has to fail loudly: a suite that quietly tests nothing is worse than
 * no suite, because it also spends the credibility a suite is supposed to earn.
 *
 * So this connects, as the application role, and checks the schema is really
 * there. There is no configuration in which it lets Playwright proceed against
 * a database that is missing, empty, or half-migrated.
 */

import postgres from 'postgres';
import { COMPOSE_FILE, DATABASE_URL, HOSTED, USING_EXTERNAL_DATABASE, WEB_ORIGIN } from './env';

/** Present after `0001_initial_schema.sql`. Absent means nothing has migrated. */
const CANARY_TABLES = ['users', 'workspaces', 'members', 'channels', 'threads', 'messages'];

/**
 * Every route the suite visits.
 *
 * `next dev` compiles a route the first time it is requested, and under
 * parallel workers that cost lands inside whichever test happened to get there
 * first — as a mysterious ten-second wait in an assertion that has nothing to
 * do with compilation. Paying it once, here, in series, removes a whole class
 * of flake that looks exactly like an application bug.
 */
const ROUTES = [
  '/',
  '/sign-in',
  '/sign-up',
  '/forgot-password',
  '/reset-password',
  '/auth/callback',
  '/w',
  '/w/warm-up',
  '/w/warm-up/c/warm-up',
  '/w/warm-up/settings/profile',
];

export default async function globalSetup(): Promise<void> {
  await assertDatabaseIsUsable();
  await warmRoutes();
}

async function assertDatabaseIsUsable(): Promise<void> {
  // Hosted, this goes through the transaction pooler, as the app does: no
  // prepared statements there.
  const sql = postgres(DATABASE_URL, {
    max: 1,
    connect_timeout: 10,
    onnotice: () => {},
    prepare: !HOSTED,
  });

  try {
    const rows = await sql<{ table_name: string }[]>`
      select table_name
        from information_schema.tables
       where table_schema = 'public'
         and table_name in ${sql(CANARY_TABLES)}
    `;

    const found = new Set(rows.map((row) => row.table_name));
    const missing = CANARY_TABLES.filter((table) => !found.has(table));

    if (missing.length > 0) {
      throw new Error(`the schema is incomplete — missing table(s): ${missing.join(', ')}`);
    }
  } catch (error) {
    throw new Error(
      [
        'The end-to-end database is not usable, so no tests were run.',
        '',
        `  ${error instanceof Error ? error.message : String(error)}`,
        '',
        `  connecting as: ${redact(DATABASE_URL)}`,
        '',
        USING_EXTERNAL_DATABASE
          ? [
              'E2E_DATABASE_URL is set, so the suite did not manage any containers.',
              'Make sure that database exists, is reachable, and has had the',
              'Stoop migrations applied:',
              '',
              '  DATABASE_URL=$E2E_MIGRATION_DATABASE_URL node packages/db/dist/migrate.js',
            ].join('\n')
          : [
              'The suite manages its own services. Start a Docker daemon and run',
              'again, or bring them up by hand:',
              '',
              `  docker compose -f ${COMPOSE_FILE} up -d --wait`,
            ].join('\n'),
        '',
        'Nothing is skipped when the stack is missing. A suite that passes',
        'because nothing was running is worse than no suite at all.',
      ].join('\n'),
    );
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/** Best effort. A route that will not compile fails in the test that needs it. */
async function warmRoutes(): Promise<void> {
  await Promise.all(ROUTES.map((route) => fetch(`${WEB_ORIGIN}${route}`).catch(() => undefined)));
}

/** Connection strings end up in CI logs. The password does not need to. */
function redact(url: string): string {
  return url.replace(/\/\/([^:/@]+):[^@]*@/, '//$1:***@');
}
