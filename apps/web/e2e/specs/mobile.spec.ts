import { type App, expect, test } from '../fixtures';

/**
 * Stoop on a phone (the `mobile-chrome` project: Pixel 7, touch, no hover).
 *
 * Everything here was broken or missing on a phone until Dec 3: message
 * actions only appeared on mouse hover, a tap could react by itself, the
 * drawer stayed open over the page, and Back left the channel instead of
 * closing what was open.
 */

async function channelWith(app: App, slug: string, text: string) {
  const workspace = await app.createFirstWorkspace(slug);
  const channel = await app.createChannel(workspace.id, 'Engineering');
  await app.sendMessage(workspace.id, channel.id, text);
  return { workspace, channel };
}

test('a tap on a message shows its actions, and reacting works', async ({
  page,
  app,
  signedIn,
  slug,
}) => {
  expect(signedIn.email).toBeTruthy();
  const { channel } = await channelWith(app, slug, 'tap me');
  await page.goto(`/w/${slug}/c/${channel.id}`);
  await expect(page.getByText('tap me', { exact: true })).toBeVisible();

  const react = page.getByRole('button', { name: 'React with thumbsup' });
  // The toolbar the button sits in is what fades in and out.
  const toolbar = react.locator('xpath=..');
  await expect(toolbar).toHaveCSS('opacity', '0');

  // Tapped right where the first reaction will appear. The tap must only
  // select the message: selecting on pointer-up let the tap's own click land
  // on the reaction that appeared under the finger (found live, Dec 3).
  const spot = await react.boundingBox();
  if (!spot) throw new Error('the reaction button has no box');
  await page.touchscreen.tap(spot.x + spot.width / 2, spot.y + spot.height / 2);
  await expect(toolbar).toHaveCSS('opacity', '1');
  await page.waitForTimeout(500);
  await expect(page.getByRole('button', { name: /, 1 reaction/ })).toHaveCount(0);

  await react.tap();
  await expect(page.getByRole('button', { name: /thumbsup, 1 reaction/ })).toBeVisible({
    timeout: 10_000,
  });

  // A tap elsewhere lets go.
  await page.getByRole('heading', { name: 'Engineering' }).tap();
  await expect(toolbar).toHaveCSS('opacity', '0');
});

test('the drawer closes on any link, even the page already open', async ({
  page,
  app,
  signedIn,
  slug,
}) => {
  expect(signedIn.email).toBeTruthy();
  const { channel } = await channelWith(app, slug, 'hello');
  await page.goto(`/w/${slug}/c/${channel.id}`);
  await expect(page.getByRole('heading', { name: 'Engineering' })).toBeVisible();

  const menu = page.getByRole('button', { name: 'Open navigation' });
  await menu.tap();
  await expect(page.getByRole('button', { name: 'Close navigation' }).first()).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  // The channel already on screen: no navigation happens, the drawer must
  // still get out of the way.
  await page.getByRole('complementary').getByRole('link', { name: 'Engineering' }).tap();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await expect(page).toHaveURL(new RegExp(`/c/${channel.id}`));
});

test('Back closes the drawer and the thread, and stays in the channel', async ({
  page,
  app,
  signedIn,
  slug,
}) => {
  expect(signedIn.email).toBeTruthy();
  const { channel } = await channelWith(app, slug, 'who owns this?');
  await page.goto(`/w/${slug}`);
  await page.goto(`/w/${slug}/c/${channel.id}`);
  const here = new RegExp(`/c/${channel.id}$`);
  await expect(page.getByRole('heading', { name: 'Engineering' })).toBeVisible();

  // The drawer.
  const menu = page.getByRole('button', { name: 'Open navigation' });
  await menu.tap();
  await expect(page.getByRole('button', { name: 'Close navigation' }).first()).toBeVisible();
  await page.goBack();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await expect(page).toHaveURL(here);

  // The thread: over the whole screen on a phone.
  await page.getByText('who owns this?', { exact: true }).tap();
  await page.getByRole('button', { name: 'Reply in thread' }).tap();
  const thread = page.getByRole('complementary', { name: 'Thread' });
  await expect(thread).toBeVisible();
  const box = await thread.boundingBox();
  expect(box?.width).toBe(page.viewportSize()?.width);
  await page.goBack();
  await expect(thread).toHaveCount(0);
  await expect(page).toHaveURL(here);

  // Closed with its X instead, it leaves nothing behind: Back now goes to
  // the page before the channel, as it would have without the thread.
  await page.getByText('who owns this?', { exact: true }).tap();
  await page.getByRole('button', { name: 'Reply in thread' }).tap();
  await expect(thread).toBeVisible();
  await thread.getByRole('button', { name: 'Close thread' }).tap();
  await expect(thread).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/w/${slug}$`));
});

test('on a tablet the thread covers the channel instead of squeezing it', async ({
  page,
  app,
  signedIn,
  slug,
}) => {
  expect(signedIn.email).toBeTruthy();
  const { channel } = await channelWith(app, slug, 'a long discussion');
  // iPad Air portrait: a 400px panel beside the channel left it ~40px wide.
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.goto(`/w/${slug}/c/${channel.id}`);
  await page.getByText('a long discussion', { exact: true }).tap();
  await page.getByRole('button', { name: 'Reply in thread' }).tap();
  const thread = page.getByRole('complementary', { name: 'Thread' });
  await expect(thread).toBeVisible();
  const box = await thread.boundingBox();
  const main = await page.getByRole('main').boundingBox();
  // As wide as the channel area it covers (here 492px beside the 328px of
  // navigation), not a 400px column squeezing the channel beside it.
  expect(Math.round(box?.width ?? 0)).toBe(Math.round(main?.width ?? -1));
});

test('on a phone keyboard Enter adds a line, the box grows, and Send sends', async ({
  page,
  app,
  signedIn,
  slug,
}) => {
  // A phone keyboard has no Shift+Enter, so a message of more than one line
  // could not be typed: Enter always sent (found Dec 3). The box also stayed
  // one line high.
  expect(signedIn.email).toBeTruthy();
  const { channel } = await channelWith(app, slug, 'hello');
  await page.goto(`/w/${slug}/c/${channel.id}`);
  const box = page.getByRole('textbox', { name: /Message Engineering/ });
  await box.tap();
  const oneLine = (await box.boundingBox())?.height ?? 0;

  await box.pressSequentially('first line');
  await page.keyboard.press('Enter');
  await box.pressSequentially('second line');
  await page.keyboard.press('Enter');
  await box.pressSequentially('third line');
  await expect(box).toHaveValue('first line\nsecond line\nthird line');
  expect((await box.boundingBox())?.height ?? 0).toBeGreaterThan(oneLine + 20);

  await page.getByRole('button', { name: 'Send message' }).tap();
  await expect(box).toHaveValue('');
  await expect(page.getByRole('article').getByText('third line')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole('article').getByText('first line')).toBeVisible();
});
