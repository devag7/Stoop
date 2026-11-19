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
 *   E2E_COMPOSE_FILE            compose file(s) to bring up, comma-separated
 *                               (skipped when unset)
 *   E2E_HOSTED                  "1" for the hosted stack: also makes the file
 *                               bucket, which the hosted app does not do itself
 *   E2E_MIGRATION_DATABASE_URL  owner connection; migrations need DDL
 *   DATABASE_URL                the app role, reported in failures for context
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

const COMPOSE_FILE = process.env.E2E_COMPOSE_FILE;
const COMPOSE_ARGS = (COMPOSE_FILE ?? '')
  .split(',')
  .filter(Boolean)
  .flatMap((file) => ['-f', file]);
const HOSTED = process.env.E2E_HOSTED === '1';
const PROJECT = process.env.E2E_COMPOSE_PROJECT ?? 'stoop-e2e';
const FRESH = process.env.E2E_FRESH === '1';
const MIGRATION_DATABASE_URL = process.env.E2E_MIGRATION_DATABASE_URL;
const MIGRATOR = 'packages/db/dist/migrate.js';

async function main() {
  if (COMPOSE_FILE) await startServices();
  await migrate();
  if (HOSTED) await makeBucket();
}

async function startServices() {
  try {
    // The fresh-install suite needs a database nobody has used: a run left
    // behind by the last one would already have its owner.
    if (FRESH) {
      await run('docker', ['compose', '-p', PROJECT, ...COMPOSE_ARGS, 'down', '-v'], {
        maxBuffer: 32 * 1024 * 1024,
      });
    }
    await run(
      'docker',
      ['compose', '-p', PROJECT, ...COMPOSE_ARGS, 'up', '-d', '--wait', '--wait-timeout', '120'],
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
      `  docker compose ${COMPOSE_ARGS.join(' ')} up -d --wait`,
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
/**
 * The hosted app never creates its bucket (an R2 bucket is made once, by
 * hand), so the stack makes MinIO's, with the same function self-host uses.
 */
async function makeBucket() {
  try {
    await run(
      'node',
      [
        '--input-type=module',
        '-e',
        [
          "import { createStorageClient, ensureBucket } from './packages/server-core/dist/storage.js';",
          'const env = { S3_ENDPOINT: process.env.S3_ENDPOINT, S3_REGION: "us-east-1", S3_FORCE_PATH_STYLE: true,',
          '  S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY };',
          'await ensureBucket(createStorageClient(env), process.env.S3_BUCKET);',
        ].join('\n'),
      ],
      { maxBuffer: 32 * 1024 * 1024 },
    );
  } catch (error) {
    fail(['The file bucket could not be made on the hosted stack.', '', detail(error)]);
  }
}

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
