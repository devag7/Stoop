import { expect, fillWhenReady, test } from '../fixtures';

/**
 * Joining by invitation link, as a brand-new person.
 *
 * The only way in on an install without email, where sign-up is off. The link
 * creates the account (confirmed: the admin typed this address) and the
 * membership in one step, and the browser comes out signed in and inside the
 * workspace.
 */
test('a new person joins from an invitation link and lands in the workspace', async ({
  app,
  signedIn,
  slug,
  browser,
  account,
}) => {
  expect(signedIn.email).toBeTruthy();
  const workspace = await app.createFirstWorkspace(slug);
  const invitee = {
    name: 'Grace Hopper',
    email: `invitee-${account.email}`,
    password: account.password,
  };
  const { token } = await app.call<{ token: string }>('invitation.create', {
    workspaceId: workspace.id,
    email: invitee.email,
    role: 'member',
  });

  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const page = await context.newPage();
  await page.goto(`/invite/${workspace.id}/${token}`);

  await fillWhenReady(page.getByLabel('Name'), invitee.name);
  await fillWhenReady(page.getByLabel('Email'), invitee.email);
  await fillWhenReady(page.getByLabel('Password'), invitee.password);
  await page.getByRole('button', { name: 'Create account and join' }).click();

  // Through /w, which goes straight into the only workspace there is.
  await expect(page).toHaveURL(`/w/${workspace.slug}`, { timeout: 30_000 });

  // The same link does not work twice.
  const again = await context.request.post('/api/invitations/redeem', {
    data: { workspaceId: workspace.id, token, ...invitee },
  });
  expect(again.status()).toBe(404);
  await context.close();
});
