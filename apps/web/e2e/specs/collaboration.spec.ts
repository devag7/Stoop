import type { Browser, Page } from '@playwright/test';
import { WEB_ORIGIN } from '../env';
import { type Database, PASSWORD, expect, fillWhenReady, test } from '../fixtures';

/**
 * The things a team does on its first day: bring somebody in, make a task,
 * hand it to them, and talk to them.
 *
 * Every one of these had its API written and tested while the web app offered
 * no way to do it — an audit found eighty-two procedures with no caller. So the
 * assertions here are about the *interface*: that the control exists, that a
 * person can reach it, and that using it changes what the next screen shows.
 */

test.describe('inviting people', () => {
  test('a new person joins from an invite link without a mail server', async ({
    page,
    browser,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    await app.createFirstWorkspace(slug);

    await page.goto(`/w/${slug}/settings/people`);
    const invitee = `e2e-invitee-${Date.now().toString(36)}@sprintwire.test`;
    await fillWhenReady(page.getByLabel('Email'), invitee);
    await page.getByRole('button', { name: 'Create invite link' }).click();

    const linkField = page.getByLabel('Invite link');
    await expect(linkField).toBeVisible();
    const link = await linkField.inputValue();
    expect(link).toContain('/invite/');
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

      // Signed in, verified and a member in one step — there was no email to
      // click, and a stock install cannot send one.
      await expect(stranger).toHaveURL(new RegExp(`/w/${slug}`), { timeout: 20_000 });
    } finally {
      await stranger.context().close();
    }

    await page.reload();
    await expect(page.getByText('Grace Hopper')).toBeVisible();
  });
});

test.describe('tasks', () => {
  test('a task made from a column opens from its card and can be assigned', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const project = await app.createProject(workspace.id, 'Launch');

    await page.goto(`/w/${slug}/p/${project.id}`);
    await page.getByRole('button', { name: 'New task' }).first().click();

    const title = `Write the launch post ${Date.now().toString(36)}`;
    await fillWhenReady(page.getByLabel('Task title'), title);
    await page.getByRole('button', { name: 'Create task', exact: true }).click();

    // On the board without a reload, and a real link rather than a heading.
    const card = page.getByRole('link', { name: title });
    await expect(card).toBeVisible();
    await card.click();
    await expect(page).toHaveURL(/\/i\//);

    // The details panel saves each change on its own. Assigning yourself is the
    // smallest edit that proves the panel is wired to the API.
    const me = page.getByRole('button', { name: new RegExp(signedIn.name ?? 'e2e', 'i') }).first();
    await expect(me).toBeVisible();
    await me.click();
    await expect(me).toHaveAttribute('aria-pressed', 'true');

    await page.reload();
    await expect(
      page.getByRole('button', { name: new RegExp(signedIn.name ?? 'e2e', 'i') }).first(),
    ).toHaveAttribute('aria-pressed', 'true');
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
    email: `e2e-ada-${Date.now().toString(36)}@sprintwire.test`,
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
