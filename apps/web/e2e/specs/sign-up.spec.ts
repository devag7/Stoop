import { latestEmail, verifyLink } from '../auth';
import { expect, fillWhenReady, test } from '../fixtures';

/**
 * The first thirty seconds of a new account.
 *
 * Sign-up issues no session: the address is confirmed first, by the link in
 * an email the sign-in server sends. The suite's GoTrue sends it to Mailpit,
 * and the test opens it the way a person would.
 */
test.describe('sign-up', () => {
  test('a new account confirms its address from the email and lands in the app', async ({
    page,
    account,
  }) => {
    await page.goto('/sign-up');

    await fillWhenReady(page.getByLabel('Name'), account.name);
    await fillWhenReady(page.getByLabel('Email'), account.email);
    await fillWhenReady(page.getByLabel('Password'), account.password);
    await page.getByRole('button', { name: 'Create account' }).click();

    // No session is issued, so there is nowhere to redirect to. Saying so
    // plainly is the whole job of this screen.
    await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
    await expect(page.getByText(account.email)).toBeVisible();

    const email = await latestEmail(page.request, account.email);
    expect(email.subject).toBe('Confirm your Stoop account');

    // The link goes through the sign-in server and back to /auth/callback,
    // which finishes signing in in this browser and carries on to /w — for an
    // account that belongs to nothing yet, the create-your-workspace screen.
    await page.goto(verifyLink(email.text));
    await expect(page).toHaveURL('/w', { timeout: 30_000 });
    await expect(page.getByRole('heading', { name: 'Create your workspace' })).toBeVisible();
  });

  test('the link opened in another browser confirms the address and asks to sign in', async ({
    page,
    browser,
    account,
  }) => {
    await page.goto('/sign-up');
    await fillWhenReady(page.getByLabel('Name'), account.name);
    await fillWhenReady(page.getByLabel('Email'), account.email);
    await fillWhenReady(page.getByLabel('Password'), account.password);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();

    const link = verifyLink((await latestEmail(page.request, account.email)).text);
    const elsewhere = await browser.newContext({ baseURL: page.url() });
    const phone = await elsewhere.newPage();
    await phone.goto(link);
    await expect(phone.getByRole('heading', { name: "You're confirmed" })).toBeVisible();

    await phone.getByRole('link', { name: 'Sign in' }).click();
    await fillWhenReady(phone.getByLabel('Email'), account.email);
    await fillWhenReady(phone.getByLabel('Password'), account.password);
    await phone.getByRole('button', { name: 'Sign in' }).click();
    await expect(phone).toHaveURL('/w', { timeout: 30_000 });
    await elsewhere.close();
  });

  test('signing in before the address is confirmed is refused, and says why', async ({
    page,
    app,
    account,
  }) => {
    await app.createAccount(account);

    await page.goto('/sign-in');
    await fillWhenReady(page.getByLabel('Email'), account.email);
    await fillWhenReady(page.getByLabel('Password'), account.password);
    await page.getByRole('button', { name: 'Sign in' }).click();

    // By its text: Next's route announcer is an (empty) alert region too.
    await expect(page.getByRole('alert').filter({ hasText: 'confirm your address' })).toBeVisible();
    // Still on the form. An unconfirmed account must never reach /w.
    await expect(page).toHaveURL(/\/sign-in/);
  });

  test('with sign-up switched off, the page says how to join instead', async ({ page }) => {
    // What a server with no email reports. The suite's own has Mailpit, so the
    // answer is stood in for here; the switch itself is infra/auth/entrypoint.sh,
    // tested on its own.
    await page.route('**/auth/v1/settings', (route) =>
      route.fulfill({ json: { disable_signup: true, external: {} } }),
    );
    await page.goto('/sign-up');
    await expect(page.getByRole('heading', { name: 'Joining by invitation' })).toBeVisible();
    await expect(page.getByLabel('Password')).toHaveCount(0);

    await page.goto('/sign-in');
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Create one' })).toHaveCount(0);
  });
});
