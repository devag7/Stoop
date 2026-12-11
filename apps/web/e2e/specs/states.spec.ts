import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';

/**
 * A list that fails to load says so, and offers to try again.
 *
 * Before, a failed list read showed its empty state ("Nothing saved", "You are
 * all caught up"), which is a lie that looks like good news, and a failed
 * workspace lookup left the skeleton up for ever. Each screen here has its
 * list request fail, must say "Couldn't load …" (and not its empty state),
 * and must recover with "Try again" once the server answers.
 */

const SCREENS = [
  { path: 'saved', procedure: 'saved.list', empty: 'Nothing saved' },
  { path: 'inbox', procedure: 'inbox.list', empty: 'You are all caught up' },
  { path: 'threads', procedure: 'thread.mine', empty: 'No threads yet' },
  { path: 'd', procedure: 'document.list', empty: 'No documents' },
  { path: 'drafts', procedure: 'scheduledMessage.list', empty: 'Nothing scheduled' },
  { path: 'dms', procedure: 'channel.list', empty: 'No conversations yet' },
] as const;

/** Fails every tRPC request that asks for `procedure` until `heal()` is called. */
async function failing(page: Page, procedure: string): Promise<{ heal: () => void }> {
  let broken = true;
  await page.route('**/api/trpc/**', async (route) => {
    if (broken && route.request().url().includes(procedure)) {
      await route.fulfill({ status: 500, contentType: 'text/plain', body: 'down' });
      return;
    }
    await route.fallback();
  });
  return {
    heal: () => {
      broken = false;
    },
  };
}

test.describe('list states', () => {
  for (const screen of SCREENS) {
    test(`${screen.path}: a failed load says so and recovers with Try again`, async ({
      page,
      app,
      signedIn,
      slug,
    }) => {
      expect(signedIn.email).toBeTruthy();
      await app.createFirstWorkspace(slug);
      const outage = await failing(page, screen.procedure);

      await page.goto(`/w/${slug}/${screen.path}`);
      const failed = page
        .getByRole('main')
        .getByRole('alert')
        .filter({ hasText: /Couldn’t load/ });
      // One automatic retry first (providers.tsx), then the error.
      await expect(failed).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText(screen.empty, { exact: true })).toBeHidden();

      outage.heal();
      await failed.getByRole('button', { name: 'Try again' }).click();
      await expect(page.getByText(screen.empty, { exact: true })).toBeVisible({
        timeout: 15_000,
      });
      await expect(failed).toBeHidden();
    });
  }

  test('a failed workspace lookup ends in an error, not a skeleton that never goes', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    await app.createFirstWorkspace(slug);
    const outage = await failing(page, 'workspace.bySlug');

    await page.goto(`/w/${slug}/saved`);
    const failed = page
      .getByRole('main')
      .getByRole('alert')
      .filter({ hasText: /Couldn’t load/ });
    await expect(failed).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('main').getByRole('status')).toHaveCount(0);

    outage.heal();
    await failed.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByText('Nothing saved', { exact: true })).toBeVisible({
      timeout: 15_000,
    });
  });

  test('the inbox names what each empty view is for', async ({ page, app, signedIn, slug }) => {
    expect(signedIn.email).toBeTruthy();
    await app.createFirstWorkspace(slug);

    await page.goto(`/w/${slug}/inbox?view=archived`);
    await expect(page.getByText('Nothing archived', { exact: true })).toBeVisible();
    await expect(page.getByText('You are all caught up')).toBeHidden();

    await page.goto(`/w/${slug}/inbox`);
    await expect(page.getByText('You are all caught up')).toBeVisible();
    await page.getByRole('button', { name: 'DMs' }).click();
    await expect(page.getByText('No direct messages', { exact: true })).toBeVisible();
  });
});
