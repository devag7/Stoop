import { resolve } from 'node:path';

import { defineConfig } from '@playwright/test';

import {
  AUTH_ORIGIN,
  COMPOSE_FILES,
  EDGE_INTERNAL_KEY,
  EDGE_ORIGIN,
  EDGE_PORT,
  GATEWAY_PORT,
  GOTRUE_URL,
  MIGRATION_DATABASE_URL,
  REPO_ROOT,
  S3_ACCESS_KEY_ID,
  S3_ENDPOINT,
  S3_SECRET_ACCESS_KEY,
  SUPABASE_SECRET_KEY,
  WEB_ORIGIN,
  WEB_PORT,
  composeEnvironment,
  edgeTicketKeys,
  gotrueJwtKeys,
  hostedEnvironment,
} from './e2e/env';
import base from './playwright.config';

/**
 * The whole suite, against the hosted edition's shape (`pnpm test:e2e:hosted`).
 *
 * The same specs as the self-hosted run, against what Vercel, Cloudflare and
 * Supabase will run:
 *
 * - **web**: the app is `next build` + `next start` with `STOOP_HOSTED=true`,
 *   so the API is the catch-all route inside Next, on the page's own origin.
 * - **edge**: the Worker in `wrangler dev` (real workerd). Live updates and
 *   document rooms go there with tickets; it calls the app back signed.
 * - **stack**: Postgres behind PgBouncer in transaction mode; GoTrue signing
 *   with an ES256 key, reached through `e2e/hosted/gateway.mjs` at
 *   `/auth/v1` with a stand-in secret key, as a Supabase project is; MinIO
 *   standing in for R2; Mailpit.
 *
 * Specs that are about self-hosting by nature are left out below, each with
 * the reason. Nothing else is skipped.
 */

if (process.env.E2E_HOSTED !== '1') {
  throw new Error('Run the hosted suite with `pnpm test:e2e:hosted` (it sets E2E_HOSTED=1).');
}

const isCI = Boolean(process.env.CI);
const noProxy = { NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' };
const S3_BUCKET = 'stoop-e2e';

/**
 * Specs about self-hosting by nature, left out whole. Set on each project,
 * because a project's own `testIgnore` replaces the top-level one.
 */
const SELF_HOST_ONLY = [
  // The app's own `/auth/v1` proxy to GoTrue and its HS256 service tokens:
  // a self-hosted install's. Hosted browsers talk to Supabase directly.
  /supabase-session\.spec\.ts/,
];

export default defineConfig({
  ...base,
  projects: (base.projects ?? []).map((project) => ({
    ...project,
    testIgnore: [
      ...SELF_HOST_ONLY,
      ...(project.testIgnore === undefined
        ? []
        : Array.isArray(project.testIgnore)
          ? project.testIgnore
          : [project.testIgnore]),
    ],
  })),
  webServer: [
    {
      name: 'stack',
      command: 'node apps/web/e2e/stack.mjs && node apps/web/e2e/hosted/gateway.mjs',
      cwd: REPO_ROOT,
      url: `${AUTH_ORIGIN}/auth/v1/health`,
      env: {
        ...noProxy,
        ...composeEnvironment(),
        E2E_COMPOSE_FILE: COMPOSE_FILES,
        E2E_MIGRATION_DATABASE_URL: MIGRATION_DATABASE_URL,
        S3_ENDPOINT,
        S3_ACCESS_KEY_ID,
        S3_SECRET_ACCESS_KEY,
        S3_BUCKET,
        GATEWAY_PORT: String(GATEWAY_PORT),
        GATEWAY_UPSTREAM: GOTRUE_URL,
        GATEWAY_SECRET_KEY: SUPABASE_SECRET_KEY,
        E2E_GOTRUE_JWT_KEYS: gotrueJwtKeys(),
      },
      reuseExistingServer: !isCI,
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 300_000,
    },
    {
      name: 'edge',
      command: [
        'pnpm exec wrangler dev',
        `--port ${EDGE_PORT} --ip 127.0.0.1`,
        `--var APP_ORIGIN:${WEB_ORIGIN}`,
        `--var API_ORIGIN:${WEB_ORIGIN}`,
        `--var EDGE_TICKET_PUBLIC_KEY:${edgeTicketKeys().publicKey}`,
        `--var EDGE_INTERNAL_KEY:${EDGE_INTERNAL_KEY}`,
        `--persist-to .wrangler/e2e-hosted-${process.pid}`,
      ].join(' '),
      cwd: resolve(REPO_ROOT, 'apps/edge'),
      url: `${EDGE_ORIGIN}/health`,
      env: { ...noProxy },
      reuseExistingServer: !isCI,
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 180_000,
    },
    {
      name: 'web',
      // A production build, as Vercel serves it: the hosted API only exists
      // as a built route, and `next dev` would compile it on the first call
      // while a 60-second ticket ticks.
      command: `pnpm exec next build && pnpm exec next start --port ${WEB_PORT}`,
      url: `${WEB_ORIGIN}/api/health`,
      env: { ...noProxy, ...hostedEnvironment() },
      reuseExistingServer: !isCI,
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 600_000,
    },
  ],
});
