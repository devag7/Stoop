import { latestEmail, passwordGrant, signInContext, socketOpens, verifyLink } from '../auth';
import { WEB_ORIGIN } from '../env';
import { expect, fillWhenReady, test } from '../fixtures';

/**
 * Changing how you sign in, from Profile: the password, and the address.
 * Both ask for the current password first.
 */

const NEW_PASSWORD = 'a-brand-new-long-password';

test('changing the password signs every other device out', async ({
  page,
  app,
  signedIn,
  slug,
  browser,
  request,
}) => {
  const workspace = await app.createFirstWorkspace(slug);

  // Another device, signed in as the same person.
  const laptop = await browser.newContext({ baseURL: WEB_ORIGIN });
  await signInContext(laptop, signedIn);
  const laptopCookies = await laptop.cookies();
  await laptop.close();
  expect(await socketOpens(browser, laptopCookies, workspace.id)).toBe(true);

  await page.goto(`/w/${slug}/settings/profile`);
  await page.getByRole('button', { name: 'Change password' }).click();

  // The wrong current password changes nothing.
  await fillWhenReady(page.getByLabel('Current password'), 'not-my-password-at-all');
  await fillWhenReady(page.getByLabel('New password'), NEW_PASSWORD);
  await page.getByRole('button', { name: 'Change password' }).click();
  // Filtered by text: Next's route announcer is a role=alert too.
  await expect(
    page.getByRole('alert').filter({ hasText: 'That isn’t your current password.' }),
  ).toBeVisible();
  expect(await passwordGrant(request, signedIn)).toBe(200);

  await fillWhenReady(page.getByLabel('Current password'), signedIn.password);
  await page.getByRole('button', { name: 'Change password' }).click();
  await expect(page.getByRole('status')).toContainText('Password changed');

  expect(await passwordGrant(request, { email: signedIn.email, password: NEW_PASSWORD })).toBe(200);
  expect(await passwordGrant(request, signedIn)).toBe(400);
  // The other device is out; this one is still in.
  expect(await socketOpens(browser, laptopCookies, workspace.id)).toBe(false);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Your profile' })).toBeVisible();
});

test('changing the address needs a link from the old one and the new one', async ({
  page,
  app,
  signedIn,
  slug,
  request,
}) => {
  await app.createFirstWorkspace(slug);
  const moved = `moved-${signedIn.email}`;

  await page.goto(`/w/${slug}/settings/profile`);
  await page.getByRole('button', { name: 'Change email' }).click();
  await fillWhenReady(page.getByLabel('New email'), moved);
  await fillWhenReady(page.getByLabel('Current password'), signedIn.password);
  const asked = Date.now();
  await page.getByRole('button', { name: 'Send confirmation' }).click();
  await expect(page.getByRole('status')).toContainText('Almost done');

  const subject = 'Confirm your new email address for Stoop';
  const fromOld = await latestEmail(request, signedIn.email, { after: asked, subject });
  const fromNew = await latestEmail(request, moved, { after: asked, subject });

  // The first link is half the change, and says so.
  await page.goto(verifyLink(fromOld.text));
  await expect(page.getByRole('heading', { name: 'One more link' })).toBeVisible();
  expect(await passwordGrant(request, { email: moved, password: signedIn.password })).toBe(400);

  // The second finishes it, and lands back in Profile showing the new address.
  await page.goto(verifyLink(fromNew.text));
  await expect(page).toHaveURL(new RegExp(`/w/${slug}/settings/profile`), { timeout: 30_000 });
  await expect(page.getByText(moved, { exact: true }).first()).toBeVisible();
  expect(await passwordGrant(request, { email: moved, password: signedIn.password })).toBe(200);
});
