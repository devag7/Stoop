import { defineConfig, devices } from '@playwright/test';

import base from './playwright.config';

/**
 * The fresh-install suite: `pnpm test:e2e:fresh`.
 *
 * The same servers and harness as the main suite, on a second stack of its own
 * (`E2E_FRESH=1` in `e2e/env.ts`): an empty database, and GoTrue with no SMTP,
 * which is what a bare `install.sh` gives you. One worker, in order, because
 * the specs here share that one install and its first owner.
 */
if (process.env.E2E_FRESH !== '1') {
  throw new Error('Run the fresh-install suite with `pnpm test:e2e:fresh` (it sets E2E_FRESH=1).');
}

export default defineConfig({
  ...base,
  testDir: './e2e/fresh',
  fullyParallel: false,
  workers: 1,
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
