import { expect, test } from '../fixtures';

test.describe('auth guard', () => {
  test('an unauthenticated visitor is sent to sign-in and returned afterwards', async ({
    page,
    app,
    account,
  }) => {
    await app.createAccount(account);
    await app.verifyEmail(account.email);

    // No session: the workspace page must not render, not even long enough to
    // leak the name of a workspace this visitor may not be a member of.
    await page.goto('/w/anything');
    await expect(page).toHaveURL(`/sign-in?next=${encodeURIComponent('/w/anything')}`);

    await page.getByLabel('Email').fill(account.email);
    await page.getByLabel('Password').fill(account.password);
    await page.getByRole('button', { name: 'Sign in' }).click();

    // Back to where they were headed, not dumped on a generic landing page.
    await expect(page).toHaveURL('/w/anything');
  });

  test('an unauthenticated visitor to the root path is sent to sign-in', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL('/sign-in');
  });

  test('a signed-in visitor to the root path is sent to their workspaces', async ({
    page,
    signedIn,
  }) => {
    expect(signedIn.email).toBeTruthy();
    await page.goto('/');
    await expect(page).toHaveURL('/w');
  });
});

/**
 * A one-line security property, and a one-line test for it.
 *
 * `next` is attacker-controlled — it arrives in a link. If sign-in followed it
 * anywhere, `/sign-in?next=https://evil.example` would take somebody who has
 * just typed their password straight onto someone else's page, with the
 * sign-in still fresh in their mind and the URL bar showing where they started.
 * The rule is that `next` is honoured only when it is a same-site *path*.
 */
test.describe('open redirect', () => {
  for (const hostile of [
    'https://evil.example',
    '//evil.example',
    'javascript:alert(1)',
    'http://127.0.0.1:9/stolen',
  ]) {
    test(`signing in with next=${hostile} stays on this site`, async ({ page, app, account }) => {
      await app.createAccount(account);
      await app.verifyEmail(account.email);

      await page.goto(`/sign-in?next=${encodeURIComponent(hostile)}`);
      await page.getByLabel('Email').fill(account.email);
      await page.getByLabel('Password').fill(account.password);
      await page.getByRole('button', { name: 'Sign in' }).click();

      // Rejected outright and replaced with the default landing path.
      await expect(page).toHaveURL('/w');
    });
  }
});
