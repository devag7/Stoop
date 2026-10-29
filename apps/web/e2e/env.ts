/**
 * One place that decides where the end-to-end stack lives.
 *
 * Imported by `playwright.config.ts`, by `global-setup.ts`, and by the test
 * fixtures, so the config, the migrator and the tests cannot drift into
 * disagreeing about which database is being exercised.
 *
 * Every value is overridable, because the interesting case is pointing the
 * suite at a stack you already have running. Nothing here reads a `.env` file:
 * the whole point of the defaults below is that a bare `pnpm test:e2e` works
 * with no configuration at all.
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/** `apps/web/e2e/docker-compose.e2e.yml`, absolute. */
export const COMPOSE_FILE = resolve(here, 'docker-compose.e2e.yml');

/** Repository root, for locating the compiled migrator. */
export const REPO_ROOT = resolve(here, '../../..');

/**
 * True when the caller pointed us at their own database. When they have, we
 * touch no containers and run no `docker compose` — their stack, their rules.
 */
export const USING_EXTERNAL_DATABASE = Boolean(process.env.E2E_DATABASE_URL);

const HOST = '127.0.0.1';

/**
 * The fresh-install suite (`pnpm test:e2e:fresh`, `e2e/fresh/`): a second stack
 * on its own ports, emptied before every run, with no SMTP, so it starts
 * exactly as a bare self-hosted install does: nobody has an account, and
 * sign-up is off. It can run beside the main suite.
 */
export const FRESH = process.env.E2E_FRESH === '1';
const port = (main: number, fresh: number) => String(FRESH ? fresh : main);

const PG_PORT = process.env.E2E_POSTGRES_PORT ?? port(55432, 55442);

/**
 * What the application connects as.
 *
 * `stoop_api` — NOT the owner. Row-level security is FORCEd on every
 * tenant table, and FORCE still does not apply to a superuser, so a suite that
 * connected as `stoop` would pass every tenancy assertion vacuously.
 * See packages/db/drizzle/0002_row_level_security.sql.
 */
export const DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  `postgres://stoop_api:stoop_e2e_api@${HOST}:${PG_PORT}/stoop_e2e?sslmode=disable`;

/**
 * What migrations run as. Migrations need DDL and role management, which the
 * application role deliberately does not have — the same split
 * `infra/docker-compose.yml` makes between DATABASE_URL and
 * MIGRATION_DATABASE_URL.
 */
export const MIGRATION_DATABASE_URL =
  process.env.E2E_MIGRATION_DATABASE_URL ??
  `postgres://stoop:stoop_e2e@${HOST}:${PG_PORT}/stoop_e2e?sslmode=disable`;

export const S3_ENDPOINT = process.env.E2E_S3_ENDPOINT ?? `http://${HOST}:${port(59000, 59010)}`;
export const S3_ACCESS_KEY_ID = process.env.E2E_S3_ACCESS_KEY_ID ?? 'stoop_e2e';
export const S3_SECRET_ACCESS_KEY = process.env.E2E_S3_SECRET_ACCESS_KEY ?? 'stoop_e2e_secret';

/** Ports chosen to miss the dev app (3000) and the dev web server (3001). */
export const API_PORT = Number(process.env.E2E_API_PORT ?? port(3100, 3110));
export const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? port(3101, 3111));

export const API_ORIGIN = `http://${HOST}:${API_PORT}`;
export const WEB_ORIGIN = `http://${HOST}:${WEB_PORT}`;

/**
 * Fixed, not generated. A stable secret means a session cookie minted by one
 * run is still readable by the next, which is what makes `--repeat-each` and a
 * re-run after a crash behave the same as a cold start.
 *
 * These are test values on a loopback-only stack. They are not credentials.
 */
export const BETTER_AUTH_SECRET = 'stoop-e2e-better-auth-secret-not-a-real-one';

/**
 * The sign-in server from `docker-compose.e2e.yml`, and the JWT secret it was
 * started with (GOTRUE_JWT_SECRET there). Test values on a loopback-only stack.
 */
export const GOTRUE_URL = process.env.E2E_GOTRUE_URL ?? `http://${HOST}:${port(59999, 59989)}`;
export const AUTH_JWT_SECRET = 'stoop-e2e-jwt-secret-not-for-production';
/** Mailpit's HTTP API, where every email the stack sends lands. */
export const MAILPIT_URL = process.env.E2E_MAILPIT_URL ?? `http://${HOST}:${port(58025, 58035)}`;

/** Each suite's own Next build directory, so the two never share manifests. */
export const NEXT_DIST_DIR = FRESH ? '.next-e2e-fresh' : '.next-e2e';

/**
 * What `docker-compose.e2e.yml` interpolates: the project name, every host
 * port, the web origin GoTrue issues tokens for, and whether it has SMTP.
 * Handed to `stack.mjs`, which runs compose.
 */
export function composeEnvironment(): Record<string, string> {
  return {
    E2E_COMPOSE_PROJECT: FRESH ? 'stoop-e2e-fresh' : 'stoop-e2e',
    E2E_POSTGRES_PORT: PG_PORT,
    E2E_MINIO_PORT: new URL(S3_ENDPOINT).port,
    E2E_GOTRUE_PORT: new URL(GOTRUE_URL).port,
    E2E_MAILPIT_PORT: new URL(MAILPIT_URL).port,
    E2E_MAILPIT_SMTP_PORT: port(51025, 51035),
    E2E_WEB_ORIGIN: WEB_ORIGIN,
    // Empty means GoTrue has no mail server: sign-up is off.
    E2E_SMTP_HOST: FRESH ? '' : 'mailpit',
    ...(FRESH ? { E2E_FRESH: '1' } : {}),
  };
}
export const ENCRYPTION_MASTER_KEY = 'stoop-e2e-encryption-master-key-not-real';

/** Environment handed to both webServer processes. */
export function serverEnvironment(): Record<string, string> {
  return {
    NODE_ENV: 'development',
    DATABASE_URL,
    // No VALKEY_URL: the suite runs the default self-host shape, where presence,
    // huddles and live updates live in the app process.
    HOST,
    PORT: String(API_PORT),
    APP_URL: WEB_ORIGIN,
    BETTER_AUTH_URL: API_ORIGIN,
    BETTER_AUTH_SECRET,
    // GoTrue beside better-auth, as on a self-hosted install mid-migration:
    // both sessions are accepted, and /auth/v1 is proxied to GoTrue.
    AUTH_JWT_SECRET,
    AUTH_INTERNAL_URL: GOTRUE_URL,
    // The app's own email (invitations) goes to the same Mailpit as GoTrue's.
    // The fresh stack has none, like a bare install: invitations are links.
    ...(FRESH
      ? {}
      : {
          SMTP_HOST: HOST,
          SMTP_PORT: port(51025, 51035),
          MAIL_FROM_ADDRESS: 'stoop@stoop.test',
        }),
    ENCRYPTION_MASTER_KEY,
    // Off, deliberately. A timer firing mid-suite would make the run depend on
    // wall-clock time and on a model provider; `scheduler.tick()` is driven
    // directly where it needs testing.
    AGENT_SCHEDULER_ENABLED: 'false',
    /**
     * Raised, because the suite is not a realistic client.
     *
     * Four workers sign in dozens of accounts from 127.0.0.1 in seconds, which
     * to a per-address limiter is one caller brute-forcing. The default of 10
     * is correct and the suite was tripping it — an intermittent failure that
     * looked like a broken redirect and was the limiter doing its job.
     */
    AUTH_ATTEMPTS_PER_MINUTE: '1000',
    S3_ENDPOINT,
    S3_ACCESS_KEY_ID,
    S3_SECRET_ACCESS_KEY,
    S3_BUCKET: 'stoop-e2e',
    S3_FORCE_PATH_STYLE: 'true',
    // Errors only. A passing run should print nothing; a failing one should
    // print the thing that broke and not four hundred lines of access log.
    LOG_LEVEL: 'warn',
  };
}
