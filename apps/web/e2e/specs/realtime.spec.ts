import type { Browser, Page } from '@playwright/test';
import { signInContext } from '../auth';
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
  // The next three were lost live until Dec 2. One write's events share a
  // sequence number, and the browser dropped any event at or below the highest
  // number it had seen: a reaction or mention sends the person a notification
  // first, so their tab took that and dropped the change itself.
  test('a reaction to my message appears without a reload', async ({
    page,
    app,
    signedIn,
    slug,
    db,
    browser,
  }) => {
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Design');
    const mine = await app.sendMessage(workspace.id, channel.id, 'shipping friday');
    const second = await secondPerson(app, db, browser, workspace.id, 'e2e-react', channel.id);

    try {
      await page.goto(`/w/${slug}/c/${channel.id}`);
      await expect(page.getByText('shipping friday')).toBeVisible();

      await callAs(second, 'message.react', {
        workspaceId: workspace.id,
        id: mine.id,
        emoji: 'thumbsup',
      });

      await expect(page.getByRole('button', { name: /thumbsup, 1 reaction/ })).toBeVisible({
        timeout: PROPAGATION_BUDGET_MS,
      });
      expect(signedIn.email).toBeTruthy();

      // The notification it made says 👍, not the code behind it: Home,
      // Activity and the toast all printed ":thumbsup:" (found live, Dec 3).
      const told = page.getByRole('region', { name: 'New notifications' });
      await expect(told).toContainText('👍');
      await expect(page.getByText(':thumbsup:')).toHaveCount(0);
      for (const where of [`/w/${slug}`, `/w/${slug}/inbox`]) {
        await page.goto(where);
        await expect(page.getByText('👍').first()).toBeVisible();
        await expect(page.getByText(':thumbsup:')).toHaveCount(0);
      }
    } finally {
      await second.context().close();
    }
  });

  test('a message that mentions me appears without a reload', async ({
    page,
    app,
    signedIn,
    slug,
    db,
    browser,
  }) => {
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Design');
    const second = await secondPerson(app, db, browser, workspace.id, 'e2e-mention', channel.id);
    const [me] = await db`select id from users where email = ${signedIn.email.toLowerCase()}`;

    try {
      await page.goto(`/w/${slug}/c/${channel.id}`);
      await expect(page.getByRole('heading', { name: 'Design' })).toBeVisible();

      await callAs(second, 'message.send', {
        workspaceId: workspace.id,
        channelId: channel.id,
        body: 'can you review this?',
        mentions: [{ type: 'user', id: me?.id }],
      });

      // In the conversation itself. The mention's notification toast quotes the
      // same words, and matching that would pass with the message still missing.
      await expect(page.getByRole('article').getByText('can you review this?')).toBeVisible({
        timeout: PROPAGATION_BUDGET_MS,
      });
    } finally {
      await second.context().close();
    }
  });

  test('an open thread shows replies and reactions without a reload', async ({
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
    const root = await app.sendMessage(workspace.id, channel.id, 'who owns the release?');
    const second = await secondPerson(app, db, browser, workspace.id, 'e2e-thread', channel.id);

    try {
      await page.goto(`/w/${slug}/c/${channel.id}`);
      await page.getByText('who owns the release?', { exact: true }).hover();
      await page.getByRole('button', { name: 'Reply in thread' }).click();
      const thread = page.getByRole('complementary', { name: 'Thread' });
      await expect(thread.getByText('No replies yet')).toBeVisible();

      const reply = await callAs<{ id: string }>(second, 'message.send', {
        workspaceId: workspace.id,
        replyToMessageId: root.id,
        body: 'I do',
      });
      await expect(thread.getByText('I do', { exact: true })).toBeVisible({
        timeout: PROPAGATION_BUDGET_MS,
      });

      // A reaction to the reply, and one to the root: both live in the panel.
      await callAs(second, 'message.react', {
        workspaceId: workspace.id,
        id: reply.id,
        emoji: 'tada',
      });
      await callAs(second, 'message.react', {
        workspaceId: workspace.id,
        id: root.id,
        emoji: 'eyes',
      });
      await expect(thread.getByRole('button', { name: /tada, 1 reaction/ })).toBeVisible({
        timeout: PROPAGATION_BUDGET_MS,
      });
      await expect(thread.getByRole('button', { name: /eyes, 1 reaction/ })).toBeVisible({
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
  /** Also join this channel, which posting and reacting in it require. */
  channelId?: string,
): Promise<Page> {
  const account = {
    name: 'Grace Hopper',
    email: `${prefix}-${Date.now().toString(36)}@stoop.test`,
    password: PASSWORD,
  };
  await app.createAccount(account);
  await app.verifyEmail(account.email);
  await db`
    insert into members (workspace_id, user_id, role)
    select ${workspaceId}::uuid, id, 'member' from users where email = ${account.email}
  `;
  if (channelId) {
    await db`
      insert into channel_members (workspace_id, channel_id, user_id)
      select ${workspaceId}::uuid, ${channelId}::uuid, id from users where email = ${account.email}
    `;
  }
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

  await signInContext(context, account);

  return page;
}

/**
 * A procedure called as the second person, from their own signed-in browser:
 * the write, not the second screen, is what these tests are about.
 */
async function callAs<T = unknown>(page: Page, path: string, input: unknown): Promise<T> {
  const response = await page.request.post(`/api/trpc/${path}`, {
    headers: { origin: WEB_ORIGIN },
    data: { json: input },
  });
  const body = (await response.json()) as {
    result?: { data?: { json?: T } };
    error?: { json?: { message?: string } };
  };
  expect(body.error, `${path} failed: ${body.error?.json?.message}`).toBeUndefined();
  return body.result?.data?.json as T;
}
