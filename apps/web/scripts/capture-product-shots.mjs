/**
 * The product screenshots on the landing page, taken from the real app.
 *
 * Not mock-ups: the landing page shows exactly what someone gets. Run it against
 * a local stack with the dev seed loaded (`pnpm --filter @stoop/db seed`), then
 * commit the files it writes to `apps/web/public/product/`.
 *
 *   STOOP_SHOTS_URL=http://localhost:3001 node apps/web/scripts/capture-product-shots.mjs
 *
 * Signs in as the seed's owner, opens #design with a thread beside it, and
 * captures light and dark at desktop size, plus a phone-sized view.
 */

import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { createChunks, stringToBase64URL } from '@supabase/ssr';

const BASE = process.env.STOOP_SHOTS_URL ?? 'http://localhost:3001';
const EMAIL = process.env.SEED_EMAIL ?? 'dev@stoop.local';
const PASSWORD = process.env.SEED_PASSWORD ?? 'stoop-dev-pass';
const OUT = join(dirname(fileURLToPath(import.meta.url)), '../public/product');
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();

async function shoot({ theme, width, height, scale, name, thread }) {
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: { width, height },
    deviceScaleFactor: scale,
  });
  await context.addInitScript((value) => localStorage.setItem('stoop.theme', value), theme);
  const page = await context.newPage();
  // Signed in as the browser would be: GoTrue's password grant, then the
  // session cookie @supabase/ssr writes, split the same way when it is large.
  const signIn = await page.request.post('/auth/v1/token?grant_type=password', {
    data: { email: EMAIL, password: PASSWORD },
  });
  if (!signIn.ok()) throw new Error(`sign-in failed: ${signIn.status()}`);
  const session = await signIn.text();
  const chunks = createChunks('sb-stoop-auth-token', `base64-${stringToBase64URL(session)}`);
  await context.addCookies(chunks.map(({ name, value }) => ({ name, value, url: BASE })));

  await page.goto('/w/acme-product', { waitUntil: 'networkidle' });
  const href = await page
    .locator('a[href*="/c/"]', { hasText: /^design$/ })
    .first()
    .getAttribute('href');
  await page.goto(href, { waitUntil: 'networkidle' });
  if (thread) {
    await page
      .getByRole('button', { name: /^\d+ repl/ })
      .last()
      .click();
    await page.getByRole('complementary', { name: 'Thread' }).waitFor();
  }
  // Pointer off every message so no hover toolbar is caught mid-fade, then let
  // fonts, avatars and the socket's presence frame settle.
  await page.mouse.move(0, height - 1);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(OUT, `${name}-${theme}.png`) });
  await context.close();
}

for (const theme of ['light', 'dark']) {
  await shoot({ theme, width: 1440, height: 900, scale: 2, name: 'channel', thread: true });
  await shoot({ theme, width: 390, height: 844, scale: 2, name: 'phone', thread: false });
}

await browser.close();
console.log(`wrote screenshots to ${OUT}`);
