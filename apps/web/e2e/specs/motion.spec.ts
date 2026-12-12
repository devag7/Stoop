import type { Browser, Locator, Page } from '@playwright/test';
import { signInContext } from '../auth';
import { HOSTED, WEB_ORIGIN } from '../env';
import { type App, type Database, PASSWORD, expect, fillWhenReady, test } from '../fixtures';

/**
 * Motion that carries meaning (DESIGN.md "Motion").
 *
 * Not "is it pretty": whether the right things move and the rest stay still.
 * A message somebody sends while you watch rises in; the forty already there
 * when the channel opened do not. Somebody speaking while you read history no
 * longer drags you to the bottom: a pill says how much is waiting. And with
 * reduced motion asked for, none of it runs.
 */

/** The wrapper a message's arrival animation is set on. */
function arrival(article: Locator): Locator {
  return article.locator('xpath=..');
}

async function animationName(target: Locator): Promise<string> {
  return target.evaluate((element) => getComputedStyle(element).animationName);
}

test.describe('motion', () => {
  test('what someone sends while you watch rises in, and nothing already there moves', async ({
    page,
    app,
    db,
    browser,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Arrivals');
    await app.sendMessage(workspace.id, channel.id, 'already here when you came in');
    const grace = await secondPerson(app, db, browser, workspace.id, channel.id, 'e2e-arrive');

    try {
      await page.goto(`/w/${slug}/c/${channel.id}`);
      const old = page.getByRole('article').filter({ hasText: 'already here' });
      await expect(old).toBeVisible();
      expect(await animationName(arrival(old))).toBe('none');

      await grace.send(`/w/${slug}/c/${channel.id}`, 'fresh off the press');

      const fresh = page.getByRole('article').filter({ hasText: 'fresh off the press' });
      await expect(fresh).toBeVisible();
      expect(await animationName(arrival(fresh))).toBe('stp-arrive');
      // Still none: a new arrival does not replay what was there.
      expect(await animationName(arrival(old))).toBe('none');
    } finally {
      await grace.close();
    }
  });

  test('reading history, a new message waits behind "Jump to latest" instead of pulling you down', async ({
    page,
    app,
    db,
    browser,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'History');
    for (let index = 1; index <= 30; index += 1) {
      await app.sendMessage(workspace.id, channel.id, `older line ${index}`);
    }
    const grace = await secondPerson(app, db, browser, workspace.id, channel.id, 'e2e-pill');

    try {
      await page.goto(`/w/${slug}/c/${channel.id}`);
      await expect(page.getByRole('article').filter({ hasText: 'older line 30' })).toBeVisible();

      const scroller = page
        .getByRole('article')
        .filter({ hasText: 'older line 30' })
        .locator('xpath=ancestor::div[contains(@class, "overflow-y-auto")][1]');
      await scroller.evaluate((element) => {
        element.scrollTop = 0;
      });
      // Let LoadOlder and the scroll listener settle before measuring.
      await page.waitForTimeout(300);
      const before = await scroller.evaluate((element) => element.scrollTop);

      await grace.send(`/w/${slug}/c/${channel.id}`, 'a word while you were reading');

      const pill = page.getByRole('button', { name: 'Jump to latest' });
      await expect(pill).toBeVisible();
      await expect(pill).toHaveText('1 new message');
      // The reader was left where they were.
      const after = await scroller.evaluate((element) => element.scrollTop);
      expect(Math.abs(after - before)).toBeLessThan(4);

      await pill.click();
      await expect(
        page.getByRole('article').filter({ hasText: 'a word while you were reading' }),
      ).toBeInViewport();
      await expect(pill).toHaveCount(0);
    } finally {
      await grace.close();
    }
  });

  test('the Cmd K highlight follows the arrow keys', async ({ page, app, signedIn, slug }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    await app.createChannel(workspace.id, 'alpha-room');
    await app.createChannel(workspace.id, 'beta-room');
    await page.goto(`/w/${slug}`);

    const dialog = page.getByRole('dialog', { name: 'Search' });
    await expect(async () => {
      await page.keyboard.press('ControlOrMeta+k');
      await expect(dialog).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    await dialog.getByRole('textbox').fill('room');

    const rows = dialog.getByRole('listitem').getByRole('button');
    await expect(rows.nth(1)).toBeVisible();
    await expect(rows.nth(0)).toHaveAttribute('data-active', '');

    await page.keyboard.press('ArrowDown');
    await expect(rows.nth(1)).toHaveAttribute('data-active', '');
    await expect(rows.nth(0)).not.toHaveAttribute('data-active', '');
    // One highlight, and it is inside the active row.
    await expect(dialog.locator('[data-active] > span[aria-hidden="true"]').first()).toBeVisible();
  });

  test.describe('with reduced motion', () => {
    test('an arriving message appears without moving', async ({
      page,
      app,
      db,
      browser,
      signedIn,
      slug,
    }) => {
      expect(signedIn.email).toBeTruthy();
      const workspace = await app.createFirstWorkspace(slug);
      const channel = await app.createChannel(workspace.id, 'Stillness');
      const grace = await secondPerson(app, db, browser, workspace.id, channel.id, 'e2e-still');

      try {
        // Set on the page itself: the suite's context options win over test.use.
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.goto(`/w/${slug}/c/${channel.id}`);
        await expect(page.getByRole('heading', { name: 'Stillness' })).toBeVisible();

        await grace.send(`/w/${slug}/c/${channel.id}`, 'no fuss');

        const message = page.getByRole('article').filter({ hasText: 'no fuss' });
        await expect(message).toBeVisible();
        const seconds = await arrival(message).evaluate((element) =>
          Number.parseFloat(getComputedStyle(element).animationDuration),
        );
        expect(seconds).toBeLessThan(0.001);
      } finally {
        await grace.close();
      }
    });
  });

  test('the landing page reads in full without JavaScript', async ({ browser }) => {
    test.skip(
      !HOSTED,
      'The landing page is the hosted edition only; self-host sends / to sign-in.',
    );
    // Sections fade up as they scroll in, but only after the page has loaded
    // and only below the fold: crawlers and no-JS readers see every word.
    const context = await browser.newContext({ baseURL: WEB_ORIGIN, javaScriptEnabled: false });
    const page = await context.newPage();
    try {
      await page.goto('/');
      const faq = page.getByRole('heading', { level: 2 }).last();
      await faq.scrollIntoViewIfNeeded();
      await expect(faq).toBeVisible();
      expect(await faq.evaluate((element) => getComputedStyle(element).opacity)).toBe('1');
      expect(
        await faq.evaluate((element) => {
          let node: Element | null = element;
          while (node) {
            if (getComputedStyle(node).opacity !== '1') return false;
            node = node.parentElement;
          }
          return true;
        }),
      ).toBe(true);
      // The typed-out conversation is there in full, finished, without a script.
      await expect(page.getByText('Both fixed. Shipping at 4')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Play again' })).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('the landing chat demo plays once when reached, then offers to play again', async ({
    browser,
  }) => {
    test.skip(
      !HOSTED,
      'The landing page is the hosted edition only; self-host sends / to sign-in.',
    );
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();
    try {
      await page.goto('/');
      // In the conversation, not the composer it is typed into.
      const last = page
        .locator('figure')
        .getByRole('listitem')
        .filter({ hasText: 'Both fixed. Shipping at 4' });
      // Below the fold, it waits: emptied after hydration, not yet played.
      await expect(last).toBeHidden();
      await page
        .getByRole('heading', { name: 'What is it like to use Stoop?' })
        .scrollIntoViewIfNeeded();
      await page.mouse.wheel(0, 250);
      // Someone types before their message arrives…
      await expect(page.getByText('is typing…').first()).toBeVisible();
      // …and it ends finished, with the choice to watch it again, never looping.
      await expect(last).toBeVisible({ timeout: 15_000 });
      const again = page.getByRole('button', { name: 'Play again' });
      await expect(again).toBeVisible();
      await again.click();
      await expect(last).toBeHidden();
      await expect(last).toBeVisible({ timeout: 15_000 });
    } finally {
      await context.close();
    }
  });
});

/**
 * Someone else in the channel, on a desktop browser of their own, who can
 * say something through the composer.
 */
async function secondPerson(
  app: App,
  db: Database,
  browser: Browser,
  workspaceId: string,
  channelId: string,
  prefix: string,
): Promise<{ send: (path: string, text: string) => Promise<void>; close: () => Promise<void> }> {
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
  await db`
    insert into channel_members (workspace_id, channel_id, user_id)
    select ${workspaceId}::uuid, ${channelId}::uuid, id from users where email = ${account.email}
  `;
  const context = await browser.newContext({
    baseURL: WEB_ORIGIN,
    viewport: { width: 1280, height: 800 },
    hasTouch: false,
    isMobile: false,
    reducedMotion: 'no-preference',
  });
  await signInContext(context, account);
  const page: Page = await context.newPage();
  let opened = '';
  return {
    async send(path, text) {
      if (opened !== path) {
        await page.goto(path);
        opened = path;
      }
      const box = page.getByRole('textbox', { name: /^Message/ });
      await expect(async () => {
        await fillWhenReady(box, text);
        await box.press('Enter');
        await expect(page.getByRole('article').filter({ hasText: text })).toBeVisible({
          timeout: 3_000,
        });
      }).toPass({ timeout: 30_000 });
    },
    close: () => context.close(),
  };
}
