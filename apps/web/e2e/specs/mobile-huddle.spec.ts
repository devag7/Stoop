import { expect, test } from '../fixtures';

/**
 * A huddle on a phone (the `mobile-chrome` project), with a synthetic
 * microphone as in the huddle project: see playwright.config. A file of its
 * own because those browser flags apply to a whole worker.
 */
test.use({
  launchOptions: {
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ],
  },
});

test('the huddle does not cover the message box', async ({ page, app, signedIn, slug }) => {
  // In the bottom-left corner it covered the attach, emoji and @ buttons
  // and most of the message box on a phone (found Dec 3).
  expect(signedIn.email).toBeTruthy();
  const workspace = await app.createFirstWorkspace(slug);
  const channel = await app.createChannel(workspace.id, 'Engineering');
  await page.goto(`/w/${slug}/c/${channel.id}`);
  await page.getByRole('button', { name: 'Start a huddle' }).tap();
  const dock = page.getByRole('region', { name: 'Huddle' });
  await expect(dock).toBeVisible({ timeout: 15_000 });

  const box = await page.getByRole('textbox', { name: /Message Engineering/ }).boundingBox();
  const over = await dock.boundingBox();
  if (!box || !over) throw new Error('missing a box');
  const overlaps =
    over.x < box.x + box.width &&
    box.x < over.x + over.width &&
    over.y < box.y + box.height &&
    box.y < over.y + over.height;
  expect(overlaps, `dock ${JSON.stringify(over)} over box ${JSON.stringify(box)}`).toBe(false);
});
