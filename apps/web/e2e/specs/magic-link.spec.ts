import { emailsTo, latestEmail, verifyLink } from '../auth';
import { expect, fillWhenReady, test } from '../fixtures';

/**
 * Signing in with a link instead of a password, on an install that sends
 * email (the suite's goes to Mailpit).
 */

test('a sign-in link from the sign-in page lands in the app', async ({
  page,
  app,
  account,
  request,
}) => {
  await app.createAccount(account);
  await app.verifyEmail(account.email);

  await page.goto('/sign-in');
  await fillWhenReady(page.getByLabel('Email'), account.email);
  const asked = Date.now();
  await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();

  const mail = await latestEmail(request, account.email, { after: asked });
  expect(mail.subject).toBe('Your Stoop sign-in link');

  // Opened in the browser that asked: signed in, and on to the app.
  await page.goto(verifyLink(mail.text));
  await expect(page.getByRole('heading', { name: 'Create your workspace' })).toBeVisible({
    timeout: 30_000,
  });
});

test('an address with no account gets the same answer, and no email', async ({ page, request }) => {
  const stranger = `e2e-nobody-${Date.now().toString(36)}@stoop.test`;
  await page.goto('/sign-in');
  await fillWhenReady(page.getByLabel('Email'), stranger);
  await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();

  // Long enough for a real send to have landed: the one above takes well
  // under a second.
  await page.waitForTimeout(3_000);
  expect(await emailsTo(request, stranger)).toEqual([]);
});

test('asks for the address before sending a link', async ({ page }) => {
  await page.goto('/sign-in');
  await expect(page.getByRole('button', { name: 'Email me a sign-in link' })).toBeVisible();
  await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
  // Filtered by text: Next's route announcer is a role=alert too.
  await expect(
    page.getByRole('alert').filter({ hasText: 'Enter your email address first.' }),
  ).toBeVisible();
  await expect(page.getByLabel('Email')).toBeFocused();
});
