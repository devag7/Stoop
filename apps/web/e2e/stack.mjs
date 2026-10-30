/**
 * Bring up the backing services and apply the migrations.
 *
 * Run as the first half of the API server's `webServer` command, not from
 * `globalSetup` — Playwright starts `webServer` entries *before* `globalSetup`,
 * and the API's readiness probe touches Postgres, so anything that prepares the
 * database has to happen ahead of the server it prepares it for. Putting it
 * here is what makes `pnpm test:e2e` a single command with nothing running
 * first.
 *
 * Plain `.mjs` because Node runs it directly, with no TypeScript loader in the
 * picture. It takes every value from the environment `playwright.config.ts`
 * hands it, so `e2e/env.ts` stays the only place that decides where things live.
 *
 * Consumed environment:
 *   E2E_COMPOSE_FILE            compose file to bring up (skipped when unset)
 *   E2E_MIGRATION_DATABASE_URL  owner connection; migrations need DDL
 *   DATABASE_URL                the app role, reported in failures for context
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

const COMPOSE_FILE = process.env.E2E_COMPOSE_FILE;
const PROJECT = process.env.E2E_COMPOSE_PROJECT ?? 'stoop-e2e';
const FRESH = process.env.E2E_FRESH === '1';
const MIGRATION_DATABASE_URL = process.env.E2E_MIGRATION_DATABASE_URL;
const MIGRATOR = 'packages/db/dist/migrate.js';

async function main() {
  if (COMPOSE_FILE) await startServices();
  await migrate();
}

async function startServices() {
  try {
    // The fresh-install suite needs a database nobody has used: a run left
    // behind by the last one would already have its owner.
    if (FRESH) {
      await run('docker', ['compose', '-p', PROJECT, '-f', COMPOSE_FILE, 'down', '-v'], {
        maxBuffer: 32 * 1024 * 1024,
      });
    }
    await run(
      'docker',
      ['compose', '-p', PROJECT, '-f', COMPOSE_FILE, 'up', '-d', '--wait', '--wait-timeout', '120'],
      { maxBuffer: 32 * 1024 * 1024 },
    );
  } catch (error) {
    fail([
      'The end-to-end services could not be started.',
      '',
      detail(error),
      '',
      'This suite needs Postgres, MinIO, GoTrue and Mailpit. Start a Docker daemon and',
      'try again, or bring them up by hand:',
      '',
      `  docker compose -f ${COMPOSE_FILE} up -d --wait`,
      '',
      'Already have a database you would rather use? Point the suite at it and',
      'nothing here runs at all:',
      '',
      '  E2E_DATABASE_URL=postgres://stoop_api:…@host:5432/db \\',
      '  E2E_MIGRATION_DATABASE_URL=postgres://stoop:…@host:5432/db \\',
      '  pnpm --filter @stoop/web test:e2e',
    ]);
  }
}

/**
 * The real migrator, not a schema dump. Shelling out to it rather than
 * importing keeps Drizzle and `pg` out of the web package's dependency graph,
 * and means a missing `packages/db/dist` fails here — with a message about
 * building — instead of as a mystery 500 in a browser three minutes later.
 */
async function migrate() {
  if (!MIGRATION_DATABASE_URL) {
    fail(['E2E_MIGRATION_DATABASE_URL is not set, so the schema cannot be applied.']);
  }

  try {
    await run('node', [MIGRATOR], {
      env: { ...process.env, DATABASE_URL: MIGRATION_DATABASE_URL },
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch (error) {
    fail([
      'Migrations did not apply, so the end-to-end suite was not run.',
      '',
      detail(error),
      '',
      `Migrator:  ${MIGRATOR}`,
      `Database:  ${redact(MIGRATION_DATABASE_URL)}`,
      `App role:  ${redact(process.env.DATABASE_URL ?? '(unset)')}`,
      '',
      'If the migrator itself is missing, build the data layer first:',
      '',
      '  pnpm --filter @stoop/db build',
    ]);
  }
}

function detail(error) {
  if (typeof error !== 'object' || error === null) return String(error);
  const parts = [error.stderr, error.stdout].filter((part) => part?.trim());
  return (parts.join('\n') || error.message || String(error)).trim();
}

/** Connection strings end up in CI logs. The password does not need to. */
function redact(url) {
  return url.replace(/\/\/([^:/@]+):[^@]*@/, '//$1:***@');
}

function fail(lines) {
  console.error(`\n${lines.join('\n')}\n`);
  process.exit(1);
}

await main();
