import type { Browser, Page } from '@playwright/test';
import { WEB_ORIGIN } from '../env';
import { type App, type Database, PASSWORD, expect, test } from '../fixtures';

/**
 * Two people, two browsers, one channel, no reload.
 *
 * Everything behind the socket — the topic algebra, the reference counting, the
 * write counter, the gateway's membership check — exists so that what someone
 * else says appears here, and appears quickly.
 *
 * Two real browser contexts signed in as two different people, rather than two
 * tabs of one session. A tab shares cookies, a service worker and a process
 * with its sibling, and would let a bug where the update travels through some
 * shared client state pass as if it had crossed the network.
 */

/** What "feels alive" is allowed to cost, end to end, in CI. */
const PROPAGATION_BUDGET_MS = 3_000;

test.describe('realtime', () => {
  test('a message someone else sends appears without a reload', async ({
    page,
    app,
    signedIn,
    slug,
    db,
    browser,
  }) => {
    expect(signedIn.email).toBeTruthy();

    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Design');
    const second = await secondPerson(app, db, browser, workspace.id, 'e2e-watcher');

    try {
      await Promise.all([
        page.goto(`/w/${slug}/c/${channel.id}`),
        second.goto(`/w/${slug}/c/${channel.id}`),
      ]);

      // Both are in the channel before anything is said. Without this the
      // assertion below could pass on a page that simply loaded late.
      await expect(page.getByRole('heading', { name: 'Design' })).toBeVisible();
      await expect(second.getByRole('heading', { name: 'Design' })).toBeVisible();

      const startedAt = Date.now();

      // Through the procedure the composer calls. The property under test is
      // that a message sent *anywhere* — the composer, the assistant, the MCP
      // server — reaches this browser over the socket.
      await app.sendMessage(workspace.id, channel.id, 'the boiler is lit');

      // The second browser is never told to reload, and never refetches on
      // focus — `refetchOnWindowFocus` is off. The only way this can pass is
      // over the socket.
      await expect(second.getByText('the boiler is lit')).toBeVisible({
        timeout: PROPAGATION_BUDGET_MS,
      });

      const elapsed = Date.now() - startedAt;
      // Reported rather than asserted tightly. The budget above is the contract;
      // this line is what tells you the number is drifting before it breaks.
      // biome-ignore lint/suspicious/noConsoleLog: the measurement is the point.
      console.log(`realtime: propagated in ${elapsed}ms`);
    } finally {
      await second.context().close();
    }
  });

  test('an edit reaches the other browser too', async ({
    page,
    app,
    signedIn,
    slug,
    db,
    browser,
  }) => {
    expect(signedIn.email).toBeTruthy();

    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Design');
    const sent = await app.sendMessage(workspace.id, channel.id, 'meet at three');
    const second = await secondPerson(app, db, browser, workspace.id, 'e2e-edit');

    try {
      await Promise.all([
        page.goto(`/w/${slug}/c/${channel.id}`),
        second.goto(`/w/${slug}/c/${channel.id}`),
      ]);
      await expect(second.getByText('meet at three')).toBeVisible();

      await app.call('message.edit', {
        workspaceId: workspace.id,
        id: sent.id,
        body: 'meet at four',
      });

      await expect(second.getByText('meet at four')).toBeVisible({
        timeout: PROPAGATION_BUDGET_MS,
      });
      await expect(second.getByText('meet at three')).toHaveCount(0);
    } finally {
      await second.context().close();
    }
  });

  test('presence shows the other person in the channel', async ({
    page,
    app,
    signedIn,
    slug,
    db,
    browser,
  }) => {
    expect(signedIn.email).toBeTruthy();

    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Design');
    const second = await secondPerson(app, db, browser, workspace.id, 'e2e-presence');

    try {
      await page.goto(`/w/${slug}/c/${channel.id}`);
      await second.goto(`/w/${slug}/c/${channel.id}`);

      // Two people in one channel is two avatars, on both screens.
      await expect(page.getByRole('group', { name: /2 people here/ })).toBeVisible({
        timeout: PROPAGATION_BUDGET_MS,
      });
      await expect(second.getByRole('group', { name: /2 people here/ })).toBeVisible({
        timeout: PROPAGATION_BUDGET_MS,
      });
    } finally {
      await second.context().close();
    }
  });
});

/**
 * A second person in the same workspace, signed in in a browser of their own.
 *
 * Added by inserting the membership row rather than through an invitation:
 * invitations have their own tests, and borrowing them here would make this
 * spec fail for reasons that have nothing to do with realtime.
 */
async function secondPerson(
  app: App,
  db: Database,
  browser: Browser,
  workspaceId: string,
  prefix: string,
): Promise<Page> {
  const account = {
    name: 'Grace Hopper',
    email: `${prefix}-${Date.now().toString(36)}@sprintwire.test`,
    password: PASSWORD,
  };
  await app.createAccount(account);
  await app.verifyEmail(account.email);
  await db`
    insert into members (workspace_id, user_id, role)
    select ${workspaceId}::uuid, id, 'member' from users where email = ${account.email}
  `;
  return signInSecondBrowser(browser, account);
}

/**
 * A second browser, signed in as someone else.
 *
 * Its own context, so it carries its own cookie jar — sharing one would make
 * both pages the same person and the test meaningless.
 */
async function signInSecondBrowser(
  browser: Browser,
  account: { email: string; password: string },
): Promise<Page> {
  const context = await browser.newContext({ baseURL: WEB_ORIGIN });
  const page = await context.newPage();

  const response = await page.request.post('/api/auth/sign-in/email', {
    headers: { origin: WEB_ORIGIN },
    data: { email: account.email, password: account.password },
  });
  expect(
    response.ok(),
    `the second browser could not sign in: ${response.status()} ${await response.text()}`,
  ).toBeTruthy();

  return page;
}
