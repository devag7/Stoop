import { socketOpens } from '../auth';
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

test('signing out closes the door to live connections', async ({
  page,
  browser,
  app,
  signedIn,
  slug,
}) => {
  expect(signedIn.email).toBeTruthy();
  const workspace = await app.createFirstWorkspace(slug);
  const cookies = await page.context().cookies();

  // The control: the same cookies open a socket while the session is live.
  expect(await socketOpens(browser, cookies, workspace.id)).toBe(true);

  await page.getByRole('button', { name: 'You' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/sign-in/);

  expect(await socketOpens(browser, cookies, workspace.id)).toBe(false);

  // And this browser is signed out: the app sends it back to sign-in.
  await page.goto(`/w/${slug}`);
  await expect(page).toHaveURL(/\/sign-in/);
});
