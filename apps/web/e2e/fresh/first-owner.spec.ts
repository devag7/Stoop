import { createHmac } from 'node:crypto';

import { expect, test } from '@playwright/test';

import { AUTH_JWT_SECRET, WEB_ORIGIN } from '../env';

/**
 * A bare self-hosted install: an empty database, and a sign-in server with
 * no mail. Nobody has an account, sign-up is off, and the one way in is the
 * setup link the installer prints. One test, in order, because each step is
 * the state the next one starts from.
 */

/** What install.sh prints and the server checks: see packages/auth/src/setup.ts. */
const TOKEN = createHmac('sha256', AUTH_JWT_SECRET)
  .update('stoop:first-owner:v1')
  .digest('base64url')
  .slice(0, 32);

const OWNER = {
  name: 'Ada Lovelace',
  email: 'owner@fresh.test',
  password: 'correct-horse-battery-staple',
};

test('the first owner comes in through the setup link, and the link then closes', async ({
  page,
  request,
}) => {
  // Without mail the sign-in server takes no sign-ups: the real setting, not
  // a stand-in.
  await page.goto('/sign-up');
  await expect(page.getByRole('heading', { name: 'Joining by invitation' })).toBeVisible();

  // Sign-in says where to go.
  await page.goto('/sign-in');
  await expect(page.getByText('This install has no accounts yet')).toBeVisible();

  // No token: the page explains where the link is.
  await page.goto('/setup');
  await expect(page.getByText('docker compose logs app | grep setup')).toBeVisible();

  // A wrong token is refused before anything is created.
  const wrong = await request.post('/api/setup/owner', {
    data: { token: `${TOKEN.slice(0, 31)}x`, ...OWNER },
  });
  expect(wrong.status()).toBe(403);
  expect((await (await request.get('/api/setup')).json()).needed).toBe(true);

  // The real link.
  await page.goto(`/setup?token=${TOKEN}`);
  await expect(page.getByRole('heading', { name: 'Set up Stoop' })).toBeVisible();
  const fill = async (label: string, value: string) => {
    const field = page.getByLabel(label);
    await field.fill(value);
    await expect(field).toHaveValue(value);
  };
  await fill('Name', OWNER.name);
  await fill('Email', OWNER.email);
  await fill('Password', OWNER.password);
  await page.getByRole('button', { name: 'Create owner account' }).click();

  // Signed in, with nowhere to belong yet.
  await expect(page).toHaveURL('/w', { timeout: 30_000 });
  await expect(page.getByRole('heading', { name: 'Create your workspace' })).toBeVisible();
  await fill('Workspace name', 'Fresh Team');
  await fill('Address', 'fresh-team');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page).toHaveURL(/\/w\/fresh-team/, { timeout: 30_000 });

  // No email here, so inviting is a link to pass on, and the screen says so.
  await page.goto('/w/fresh-team/settings/people');
  await expect(page.getByText('This install doesn’t send email')).toBeVisible();
  await fill('Email', 'colleague@fresh.test');
  await page.getByRole('button', { name: 'Create invite link' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Send this link to' })).toContainText(
    'colleague@fresh.test',
  );
  await expect(page.getByRole('status').filter({ hasText: 'could not be sent' })).toHaveCount(0);
  expect(await page.getByLabel('Invite link').inputValue()).toContain('/invite/');

  // Nothing that needs an email is offered as if it would arrive.
  await page.goto('/w/fresh-team/settings/profile');
  await expect(
    page.getByText('Changing your address needs this install to send email.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Change password' })).toBeVisible();

  // Signed out, there is no sign-in link to ask for, and a forgotten password
  // is a question for whoever runs the install.
  const visitor = await page.context().browser()?.newContext({ baseURL: WEB_ORIGIN });
  if (!visitor) throw new Error('no browser');
  const signedOut = await visitor.newPage();
  await signedOut.goto('/sign-in');
  await expect(signedOut.getByRole('link', { name: 'Forgot password?' })).toBeVisible();
  await expect(signedOut.getByRole('button', { name: 'Email me a sign-in link' })).toHaveCount(0);
  await signedOut.goto('/forgot-password');
  await expect(signedOut.getByText('This install doesn’t send email')).toBeVisible();
  await expect(signedOut.getByRole('button', { name: 'Send reset link' })).toHaveCount(0);
  await visitor.close();

  // The link is spent: the page says so, and the API refuses even the right token.
  await page.goto(`/setup?token=${TOKEN}`);
  await expect(page.getByRole('heading', { name: 'Already set up' })).toBeVisible();
  const again = await request.post('/api/setup/owner', {
    data: { token: TOKEN, ...OWNER, email: 'second@fresh.test' },
  });
  expect(again.status()).toBe(410);
  expect((await (await request.get('/api/setup')).json()).needed).toBe(false);
});
