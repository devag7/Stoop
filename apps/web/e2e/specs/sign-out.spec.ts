import type { Browser, Cookie } from '@playwright/test';

import { API_ORIGIN, WEB_ORIGIN } from '../env';
import { expect, test } from '../fixtures';

/**
 * Signing out ends the session for live connections at once.
 *
 * An HTTP request can still carry a signed-out access token until it expires
 * (an hour; accepted, and documented). A socket cannot: the server asks the
 * sign-in server's own records whether the session is still live before it
 * opens one. This opens a socket with the cookies from before sign-out, in a
 * browser that never signed out itself.
 */

async function socketOpens(browser: Browser, cookies: Cookie[]): Promise<boolean> {
  const context = await browser.newContext({ baseURL: WEB_ORIGIN });
  await context.addCookies(cookies);
  const page = await context.newPage();
  await page.goto('/sign-in');
  const opened = await page.evaluate(
    (url) =>
      new Promise<boolean>((resolve) => {
        const socket = new WebSocket(url);
        socket.onopen = () => {
          socket.close();
          resolve(true);
        };
        socket.onerror = () => resolve(false);
        setTimeout(() => resolve(false), 10_000);
      }),
    `${API_ORIGIN.replace(/^http/, 'ws')}/api/realtime`,
  );
  await context.close();
  return opened;
}

test('signing out closes the door to live connections', async ({
  page,
  browser,
  app,
  signedIn,
  slug,
}) => {
  expect(signedIn.email).toBeTruthy();
  await app.createFirstWorkspace(slug);
  const cookies = await page.context().cookies();

  // The control: the same cookies open a socket while the session is live.
  expect(await socketOpens(browser, cookies)).toBe(true);

  await page.getByRole('button', { name: 'You' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/sign-in/);

  expect(await socketOpens(browser, cookies)).toBe(false);

  // And this browser is signed out: the app sends it back to sign-in.
  await page.goto(`/w/${slug}`);
  await expect(page).toHaveURL(/\/sign-in/);
});
