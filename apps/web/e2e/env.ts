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

import { generateKeyPairSync, randomUUID } from 'node:crypto';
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
/**
 * The hosted stack (`pnpm test:e2e:hosted`): the app as `next start` with
 * STOOP_HOSTED, Postgres behind a transaction pooler, GoTrue behind a stand-in
 * for Supabase's gateway, and the edge Worker in `wrangler dev`. Its own ports,
 * so it can run beside the other two.
 */
export const HOSTED = process.env.E2E_HOSTED === '1';
const port = (main: number, fresh: number, hosted: number) =>
  String(HOSTED ? hosted : FRESH ? fresh : main);

/** The compose files the stack script starts, comma-separated. */
export const COMPOSE_FILES = HOSTED
  ? [COMPOSE_FILE, resolve(here, 'hosted/docker-compose.hosted.yml')].join(',')
  : COMPOSE_FILE;

const PG_PORT = process.env.E2E_POSTGRES_PORT ?? port(55432, 55442, 55452);

/**
 * What the application connects as.
 *
 * `stoop_api` — NOT the owner. Row-level security is FORCEd on every
 * tenant table, and FORCE still does not apply to a superuser, so a suite that
 * connected as `stoop` would pass every tenancy assertion vacuously.
 * See packages/db/drizzle/0002_row_level_security.sql.
 */
/** Hosted only: PgBouncer in transaction mode, as Supabase's port 6543. */
export const PGBOUNCER_PORT = process.env.E2E_PGBOUNCER_PORT ?? '55453';

export const DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  `postgres://stoop_api:stoop_e2e_api@${HOST}:${HOSTED ? PGBOUNCER_PORT : PG_PORT}/stoop_e2e?sslmode=disable`;

/**
 * What migrations run as. Migrations need DDL and role management, which the
 * application role deliberately does not have — the same split
 * `infra/docker-compose.yml` makes between DATABASE_URL and
 * MIGRATION_DATABASE_URL.
 */
export const MIGRATION_DATABASE_URL =
  process.env.E2E_MIGRATION_DATABASE_URL ??
  `postgres://stoop:stoop_e2e@${HOST}:${PG_PORT}/stoop_e2e?sslmode=disable`;

export const S3_ENDPOINT =
  process.env.E2E_S3_ENDPOINT ?? `http://${HOST}:${port(59000, 59010, 59020)}`;
export const S3_ACCESS_KEY_ID = process.env.E2E_S3_ACCESS_KEY_ID ?? 'stoop_e2e';
export const S3_SECRET_ACCESS_KEY = process.env.E2E_S3_SECRET_ACCESS_KEY ?? 'stoop_e2e_secret';

/** Ports chosen to miss the dev app (3000) and the dev web server (3001). */
export const API_PORT = Number(process.env.E2E_API_PORT ?? port(3100, 3110, 3120));
export const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? port(3101, 3111, 3121));

export const WEB_ORIGIN = `http://${HOST}:${WEB_PORT}`;
/** Hosted, the API is the web app itself (one origin, as on Vercel). */
export const API_ORIGIN = HOSTED ? WEB_ORIGIN : `http://${HOST}:${API_PORT}`;

/**
 * Fixed, not generated. A stable secret means a session cookie minted by one
 * run is still readable by the next, which is what makes `--repeat-each` and a
 * re-run after a crash behave the same as a cold start.
 *
 * These are test values on a loopback-only stack. They are not credentials.
 */
/**
 * The sign-in server from `docker-compose.e2e.yml`, and the JWT secret it was
 * started with (GOTRUE_JWT_SECRET there). Test values on a loopback-only stack.
 */
export const GOTRUE_URL =
  process.env.E2E_GOTRUE_URL ?? `http://${HOST}:${port(59999, 59989, 59979)}`;
export const AUTH_JWT_SECRET = 'stoop-e2e-jwt-secret-not-for-production';
/** Mailpit's HTTP API, where every email the stack sends lands. */
export const MAILPIT_URL =
  process.env.E2E_MAILPIT_URL ?? `http://${HOST}:${port(58025, 58035, 58045)}`;

/** Each suite's own Next build directory, so the two never share manifests. */
export const NEXT_DIST_DIR = HOSTED ? '.next-e2e-hosted' : FRESH ? '.next-e2e-fresh' : '.next-e2e';

/**
 * Where browsers and tests reach the sign-in server: the app's own `/auth/v1`
 * proxy on a self-hosted install, the stand-in Supabase gateway when hosted.
 */
export const GATEWAY_PORT = 59978;
export const AUTH_ORIGIN = HOSTED ? `http://${HOST}:${GATEWAY_PORT}` : WEB_ORIGIN;
/** Stand-ins for a Supabase project's two keys. Not secrets: this stack only. */
export const SUPABASE_SECRET_KEY = 'sb_secret_e2e_not_real';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_e2e_not_real';

export const EDGE_PORT = 3122;
export const EDGE_ORIGIN = `http://${HOST}:${EDGE_PORT}`;
export const EDGE_INTERNAL_KEY = 'stoop-e2e-edge-internal-key-not-for-production';

/**
 * A value made once per run and shared with every process of it: the config
 * makes it, and Playwright's workers and web servers inherit it through the
 * environment, so they all agree.
 */
function perRun(name: string, make: () => string): string {
  const existing = process.env[name];
  if (existing) return existing;
  const value = make();
  process.env[name] = value;
  return value;
}

/** GoTrue's GOTRUE_JWT_KEYS: one ES256 key, as a Supabase project with asymmetric keys. */
export function gotrueJwtKeys(): string {
  return perRun('E2E_GOTRUE_JWT_KEYS', () => {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = privateKey.export({ format: 'jwk' });
    return JSON.stringify([
      { ...jwk, kid: randomUUID(), alg: 'ES256', use: 'sig', key_ops: ['sign', 'verify'] },
    ]);
  });
}

/** The ticket signing pair (`pnpm --filter @stoop/edge keys` makes the real one). */
export function edgeTicketKeys(): { privateKey: string; publicKey: string } {
  const make = () => {
    const pair = generateKeyPairSync('ed25519');
    return JSON.stringify({
      privateKey: pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url'),
      publicKey: pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'),
    });
  };
  return JSON.parse(perRun('E2E_EDGE_TICKET_KEYS', make)) as {
    privateKey: string;
    publicKey: string;
  };
}

/**
 * What `docker-compose.e2e.yml` interpolates: the project name, every host
 * port, the web origin GoTrue issues tokens for, and whether it has SMTP.
 * Handed to `stack.mjs`, which runs compose.
 */
export function composeEnvironment(): Record<string, string> {
  return {
    E2E_COMPOSE_PROJECT: HOSTED ? 'stoop-e2e-hosted' : FRESH ? 'stoop-e2e-fresh' : 'stoop-e2e',
    E2E_POSTGRES_PORT: PG_PORT,
    E2E_MINIO_PORT: new URL(S3_ENDPOINT).port,
    E2E_GOTRUE_PORT: new URL(GOTRUE_URL).port,
    E2E_MAILPIT_PORT: new URL(MAILPIT_URL).port,
    E2E_MAILPIT_SMTP_PORT: port(51025, 51035, 51045),
    E2E_WEB_ORIGIN: WEB_ORIGIN,
    // Empty means GoTrue has no mail server: sign-up is off.
    E2E_SMTP_HOST: FRESH ? '' : 'mailpit',
    ...(FRESH ? { E2E_FRESH: '1' } : {}),
    ...(HOSTED
      ? {
          E2E_HOSTED: '1',
          E2E_PGBOUNCER_PORT: PGBOUNCER_PORT,
          E2E_AUTH_ORIGIN: AUTH_ORIGIN,
          E2E_GOTRUE_JWT_KEYS: gotrueJwtKeys(),
        }
      : {}),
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
    // The sign-in server (GoTrue), proxied at /auth/v1 as on a self-hosted
    // install.
    AUTH_JWT_SECRET,
    AUTH_INTERNAL_URL: GOTRUE_URL,
    // The app's own email (invitations) goes to the same Mailpit as GoTrue's.
    // The fresh stack has none, like a bare install: invitations are links.
    ...(FRESH
      ? {}
      : {
          SMTP_HOST: HOST,
          SMTP_PORT: port(51025, 51035, 51045),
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
     * Four workers redeem invitations and use the setup link from 127.0.0.1
     * in seconds, which to a per-address limiter is one caller guessing. The
     * default of 10 is correct for people; the suite would trip it.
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

/**
 * The hosted app's settings, as on Vercel: the API inside Next, sign-in on
 * "Supabase" (the gateway), live updates on the edge, Postgres through the
 * pooler. Production mode, because that is what `next start` serves.
 */
export function hostedEnvironment(): Record<string, string> {
  return {
    NODE_ENV: 'production',
    STOOP_HOSTED: 'true',
    STOOP_EDITION: 'cloud',
    PORT: String(WEB_PORT),
    DATABASE_URL,
    DATABASE_POOL_MODE: 'transaction',
    APP_URL: WEB_ORIGIN,
    SUPABASE_URL: AUTH_ORIGIN,
    SUPABASE_SECRET_KEY,
    SUPABASE_PUBLISHABLE_KEY,
    ENCRYPTION_MASTER_KEY,
    EDGE_URL: EDGE_ORIGIN,
    EDGE_INTERNAL_KEY,
    EDGE_TICKET_PRIVATE_KEY: edgeTicketKeys().privateKey,
    SMTP_HOST: HOST,
    SMTP_PORT: port(51025, 51035, 51045),
    MAIL_FROM_ADDRESS: 'stoop@stoop.test',
    AGENT_SCHEDULER_ENABLED: 'false',
    AUTH_ATTEMPTS_PER_MINUTE: '1000',
    S3_ENDPOINT,
    S3_ACCESS_KEY_ID,
    S3_SECRET_ACCESS_KEY,
    S3_BUCKET: 'stoop-e2e',
    S3_FORCE_PATH_STYLE: 'true',
    NEXT_DIST_DIR,
    LOG_LEVEL: 'warn',
  };
}
