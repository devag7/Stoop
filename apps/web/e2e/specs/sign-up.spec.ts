import { expect, test } from '../fixtures';

/**
 * The first thirty seconds of a fresh install.
 *
 * Sign-up deliberately does not issue a session — `requireEmailVerification`
 * is on and is not configurable per deployment — so the flow ends on "check
 * your email" rather than inside the app. The second half of this test does
 * what that screen tells a self-hoster without SMTP to do: verify the address
 * in the database, then sign in.
 */
test.describe('sign-up', () => {
  test('a new account ends on "check your email" and can sign in once verified', async ({
    page,
    app,
    account,
  }) => {
    await page.goto('/sign-up');

    await page.getByLabel('Name').fill(account.name);
    await page.getByLabel('Email').fill(account.email);
    await page.getByLabel('Password').fill(account.password);
    await page.getByRole('button', { name: 'Create account' }).click();

    // No session is issued, so there is nowhere to redirect to. Saying so
    // plainly is the whole job of this screen.
    await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
    await expect(page.getByText(account.email)).toBeVisible();

    await app.verifyEmail(account.email);

    await page.goto('/sign-in');
    await page.getByLabel('Email').fill(account.email);
    await page.getByLabel('Password').fill(account.password);
    await page.getByRole('button', { name: 'Sign in' }).click();

    // Sign-in lands on /w, which — for an account that belongs to nothing yet —
    // is the create-your-first-workspace screen.
    await expect(page).toHaveURL('/w');
    await expect(page.getByRole('heading', { name: 'Create your workspace' })).toBeVisible();
  });

  test('signing in before the address is verified is refused, and says why', async ({
    page,
    app,
    account,
  }) => {
    await app.createAccount(account);

    await page.goto('/sign-in');
    await page.getByLabel('Email').fill(account.email);
    await page.getByLabel('Password').fill(account.password);
    await page.getByRole('button', { name: 'Sign in' }).click();

    await expect(page.getByRole('alert')).toBeVisible();
    // Still on the form. An unverified account must never reach /w.
    await expect(page).toHaveURL(/\/sign-in/);
  });
});
