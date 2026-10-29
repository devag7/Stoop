import type { Browser, Page } from '@playwright/test';
import { latestEmail } from '../auth';
import { WEB_ORIGIN } from '../env';
import { type Database, PASSWORD, expect, fillWhenReady, test } from '../fixtures';

/**
 * The things a team does on its first day: bring somebody in, and talk to
 * them.
 *
 * Every one of these had its API written and tested while the web app offered
 * no way to do it — an audit found eighty-two procedures with no caller. So the
 * assertions here are about the *interface*: that the control exists, that a
 * person can reach it, and that using it changes what the next screen shows.
 */

test.describe('inviting people', () => {
  test('a new person joins from the invitation in their inbox', async ({
    page,
    browser,
    app,
    signedIn,
    slug,
    request,
  }) => {
    expect(signedIn.email).toBeTruthy();
    await app.createFirstWorkspace(slug);

    await page.goto(`/w/${slug}/settings/people`);
    // This stack sends email (to Mailpit), and the screen says so first.
    await expect(page.getByText('We email them a link.')).toBeVisible();
    const invitee = `e2e-invitee-${Date.now().toString(36)}@stoop.test`;
    await fillWhenReady(page.getByLabel('Email'), invitee);
    await page.getByRole('button', { name: 'Send invitation' }).click();

    await expect(
      page.getByRole('status').filter({ hasText: 'Invitation emailed to' }),
    ).toContainText(invitee);
    // The link stays on screen too, for an admin who would rather send it.
    const linkField = page.getByLabel('Invite link');
    await expect(linkField).toBeVisible();
    const shown = await linkField.inputValue();

    // What arrived is the same link, from this install's own address.
    const mail = await latestEmail(request, invitee);
    expect(mail.subject).toMatch(/ invited you to /);
    const link = mail.text.match(/https?:\/\/\S+\/invite\/\S+/)?.[0];
    expect(link).toBe(shown);
    if (!link) throw new Error('no invitation link in the email');
    // Scoped to the pending row. The address also appears in the one-time link
    // panel above it — correctly — so an unscoped match finds it twice.
    await expect(page.getByRole('listitem').filter({ hasText: invitee })).toBeVisible();

    // A separate browser with no session: the person on the other end of the
    // link has never been here.
    const stranger = await newBrowser(browser);
    try {
      await stranger.goto(link);
      await expect(stranger.getByRole('heading', { name: 'Join a workspace' })).toBeVisible();

      await fillWhenReady(stranger.getByLabel('Name'), 'Grace Hopper');
      await fillWhenReady(stranger.getByLabel('Email'), invitee);
      await fillWhenReady(stranger.getByLabel('Password'), PASSWORD);
      await stranger.getByRole('button', { name: 'Create account and join' }).click();

      // Signed in, verified and a member in one step: opening the emailed
      // link already proved the address.
      await expect(stranger).toHaveURL(new RegExp(`/w/${slug}`), { timeout: 20_000 });

      // And in #general with everyone else, rather than in an empty sidebar.
      await expect(stranger.getByRole('link', { name: 'general', exact: true })).toBeVisible();
    } finally {
      await stranger.context().close();
    }

    await page.reload();
    await expect(page.getByText('Grace Hopper')).toBeVisible();
  });
});

test.describe('direct messages', () => {
  test('New message opens a conversation with a colleague', async ({
    page,
    app,
    db,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const colleague = await addColleague(app, db, workspace.id);

    await page.goto(`/w/${slug}/c`);
    await page.getByRole('button', { name: 'New message' }).click();
    await fillWhenReady(page.getByLabel('Find a person'), 'Ada');
    await page.getByRole('button', { name: new RegExp(colleague.email) }).click();
    await page.getByRole('button', { name: 'Message', exact: true }).click();

    await expect(page).toHaveURL(/\/c\//);
    await expect(page.getByRole('heading', { name: 'Ada Lovelace' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start a huddle' })).toBeVisible();
  });
});

async function newBrowser(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ baseURL: WEB_ORIGIN });
  return context.newPage();
}

async function addColleague(
  app: {
    createAccount: (a: { name: string; email: string; password: string }) => Promise<void>;
    verifyEmail: (e: string) => Promise<void>;
  },
  db: Database,
  workspaceId: string,
): Promise<{ email: string }> {
  const account = {
    name: 'Ada Lovelace',
    email: `e2e-ada-${Date.now().toString(36)}@stoop.test`,
    password: PASSWORD,
  };
  await app.createAccount(account);
  await app.verifyEmail(account.email);
  await db`
    insert into members (workspace_id, user_id, role)
    select ${workspaceId}::uuid, id, 'member' from users where email = ${account.email}
  `;
  return { email: account.email };
}
