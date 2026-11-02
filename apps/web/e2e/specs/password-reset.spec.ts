import { latestEmail, passwordGrant, verifyLink } from '../auth';
import { WEB_ORIGIN } from '../env';
import { expect, fillWhenReady, test } from '../fixtures';

/**
 * "Forgot password?" from the sign-in page, through the emailed link, to a new
 * password. On an install that sends email; the fresh suite covers one that
 * does not.
 */

const SUBJECT = 'Reset your Stoop password';
const NEW_PASSWORD = 'a-brand-new-long-password';

test('a forgotten password is reset from the emailed link', async ({
  page,
  app,
  account,
  request,
  browser,
}) => {
  await app.createAccount(account);
  await app.verifyEmail(account.email);

  await page.goto('/sign-in');
  await page.getByRole('link', { name: 'Forgot password?' }).click();
  await expect(page).toHaveURL('/forgot-password');

  // The sign-in server sends one email per address per interval: a minute in
  // production, a second on the e2e stacks (GOTRUE_SMTP_MAX_FREQUENCY in
  // e2e/docker-compose.e2e.yml). The second ask below is for the same address,
  // and a fast app (`next start` on the hosted stack) got there in 0.8 s and
  // was refused with 429. So it waits out the interval, as a person would.
  const SAME_ADDRESS_INTERVAL_MS = 1_000;
  let lastAsked = 0;
  const ask = async () => {
    await fillWhenReady(page.getByLabel('Email'), account.email);
    const wait = lastAsked + SAME_ADDRESS_INTERVAL_MS + 100 - Date.now();
    if (wait > 0) await page.waitForTimeout(wait);
    const asked = Date.now();
    lastAsked = asked;
    await page.getByRole('button', { name: 'Send reset link' }).click();
    await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
    return verifyLink(
      (await latestEmail(request, account.email, { after: asked, subject: SUBJECT })).text,
    );
  };

  // Opened in another browser than the one that asked: nothing to finish
  // there, and the page says so rather than "you're confirmed".
  const first = await ask();
  const elsewhere = await browser.newContext({ baseURL: WEB_ORIGIN });
  const other = await elsewhere.newPage();
  await other.goto(first);
  await expect(other.getByRole('heading', { name: 'Open it where you asked' })).toBeVisible();
  await expect(other.getByRole('link', { name: 'Send a new link' })).toBeVisible();
  await elsewhere.close();

  // Asked again, and opened where it was asked for.
  await page.goto('/forgot-password');
  const second = await ask();
  await page.goto(second);
  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible({
    timeout: 30_000,
  });
  await fillWhenReady(page.getByLabel('New password'), NEW_PASSWORD);
  await page.getByRole('button', { name: 'Set new password' }).click();
  await expect(page.getByRole('heading', { name: 'Create your workspace' })).toBeVisible({
    timeout: 30_000,
  });

  expect(await passwordGrant(request, { email: account.email, password: NEW_PASSWORD })).toBe(200);
  expect(await passwordGrant(request, account)).toBe(400);

  // The same link does not work twice.
  await page.goto(second);
  await expect(page.getByRole('heading', { name: "That link didn't work" })).toBeVisible();
});

test('the reset page is not a way round asking for the current password', async ({
  page,
  signedIn,
}) => {
  expect(signedIn.email).toBeTruthy();
  await page.goto('/reset-password');
  await expect(page.getByRole('heading', { name: 'Change it in your profile' })).toBeVisible();
  await expect(page.getByLabel('New password')).toHaveCount(0);
});
