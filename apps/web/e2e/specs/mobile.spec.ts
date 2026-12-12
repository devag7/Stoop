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

type Box = { x: number; y: number; width: number; height: number };
const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

async function boxOf(locator: import('@playwright/test').Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (!box) throw new Error('no box: the element is not on screen');
  return box;
}

test('the actions of a tapped message sit under it, not over it', async ({
  page,
  app,
  signedIn,
  slug,
}) => {
  // Floating across the message's top edge, the toolbar covered the
  // author's name and time and the end of the message above (found Dec 3).
  expect(signedIn.email).toBeTruthy();
  const text =
    'The release goes out on Friday once the migration has run and the on-call person has signed off on it';
  const { channel } = await channelWith(app, slug, text);
  await page.goto(`/w/${slug}/c/${channel.id}`);
  const words = page.getByText(text, { exact: true });
  await words.tap();

  const toolbar = page.getByRole('button', { name: 'React with thumbsup' }).locator('xpath=..');
  await expect(toolbar).toHaveCSS('opacity', '1');
  const byline = page.getByRole('article').locator('header');
  expect(overlaps(await boxOf(toolbar), await boxOf(words))).toBe(false);
  expect(overlaps(await boxOf(toolbar), await boxOf(byline))).toBe(false);
  // And still on screen, under the message rather than off to one side.
  const shown = await boxOf(toolbar);
  expect(shown.y).toBeGreaterThanOrEqual((await boxOf(words)).y);
  expect(shown.x + shown.width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
});

test('what a finger taps is at least 40 pixels', async ({ page, app, signedIn, slug }) => {
  // Desktop-sized controls (28–32px) were hard to hit on a phone.
  expect(signedIn.email).toBeTruthy();
  const { channel } = await channelWith(app, slug, 'big enough');
  await page.goto(`/w/${slug}/c/${channel.id}`);
  await page.getByText('big enough', { exact: true }).tap();
  await page.getByRole('button', { name: 'React with thumbsup' }).tap();
  const chip = page.getByRole('button', { name: /thumbsup, 1 reaction/ });
  await expect(chip).toBeVisible({ timeout: 10_000 });
  await page.getByText('big enough', { exact: true }).tap();

  const targets = [
    page.getByRole('button', { name: 'Reply in thread' }),
    page.getByRole('button', { name: 'React with any emoji' }),
    page.getByRole('button', { name: 'More actions' }),
    page.getByRole('button', { name: 'Send message' }),
    page.getByRole('button', { name: 'Open navigation' }),
  ];
  for (const target of targets) {
    const box = await boxOf(target);
    expect(
      Math.min(box.width, box.height),
      await target.getAttribute('aria-label'),
    ).toBeGreaterThanOrEqual(40);
  }
  // Reaction chips sit in a row of their own, so 32px tall is enough there.
  expect((await boxOf(chip)).height).toBeGreaterThanOrEqual(32);

  await page.getByRole('button', { name: 'Open navigation' }).tap();
  const drawer = page.getByRole('complementary');
  const row = drawer.getByRole('link', { name: 'Engineering' });
  expect((await boxOf(row)).height).toBeGreaterThanOrEqual(40);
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

test('a channel picked in the drawer opens, and Back returns from it', async ({
  page,
  app,
  signedIn,
  slug,
}) => {
  // Closing the drawer took its Back entry off while Next was still loading
  // the channel, and that cancelled it: the drawer closed and the old page
  // stayed (found live, Dec 3, after the drawer learned to close on Back).
  expect(signedIn.email).toBeTruthy();
  const { workspace, channel } = await channelWith(app, slug, 'first');
  const other = await app.createChannel(workspace.id, 'Design');
  await page.goto(`/w/${slug}/c/${channel.id}`);
  await expect(page.getByRole('heading', { name: 'Engineering' })).toBeVisible();

  const menu = page.getByRole('button', { name: 'Open navigation' });
  await menu.tap();
  await page.getByRole('complementary').getByRole('link', { name: 'Design' }).tap();
  await expect(page).toHaveURL(new RegExp(`/c/${other.id}$`));
  await expect(page.getByRole('heading', { name: 'Design' })).toBeVisible();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');

  // One Back press goes to the previous channel: no entry left behind.
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/c/${channel.id}$`));
  await expect(page.getByRole('heading', { name: 'Engineering' })).toBeVisible();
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
  // Measured once its slide has settled: mid-animation the transform makes
  // the box a fraction of a pixel off.
  await expect
    .poll(async () => (await thread.boundingBox())?.width)
    .toBe(page.viewportSize()?.width);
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
  // The box grows over 120 ms, so read it once it has.
  await expect
    .poll(async () => (await box.boundingBox())?.height ?? 0)
    .toBeGreaterThan(oneLine + 20);

  await page.getByRole('button', { name: 'Send message' }).tap();
  await expect(box).toHaveValue('');
  await expect(page.getByRole('article').getByText('third line')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole('article').getByText('first line')).toBeVisible();
});

test('star, mute and the channel panels fit on a phone', async ({ page, app, signedIn, slug }) => {
  expect(signedIn.email).toBeTruthy();
  const { channel } = await channelWith(app, slug, 'hello');
  await page.goto(`/w/${slug}/c/${channel.id}`);
  await expect(page.getByRole('heading', { name: 'Engineering' })).toBeVisible();
  const width = page.viewportSize()?.width ?? 0;

  // Hidden below 640px, and not in the ⋯ menu either (found Dec 3).
  await expect(page.getByRole('button', { name: 'Star this channel' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Mute this channel' })).toBeVisible();

  // Every popover inside the screen, left and right.
  const inside = async (box: { x: number; width: number } | null) => {
    expect(box).not.toBeNull();
    expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
  };
  const members = page.getByRole('button', { name: 'Members and pinned messages' });
  await members.tap();
  await inside(
    await page.getByRole('region', { name: 'Members and pinned messages' }).boundingBox(),
  );
  await members.tap();

  await page.getByRole('button', { name: 'Open navigation' }).tap();
  await page.getByRole('button', { name: 'Switch workspace' }).tap();
  await inside(await page.getByRole('menu').first().boundingBox());
});

test('a menu stays open while the address bar or keyboard changes the height', async ({
  page,
  app,
  signedIn,
  slug,
}) => {
  // On a phone both are resizes, and any resize closed the menu mid-use
  // (found Dec 3). A change of width still closes it.
  expect(signedIn.email).toBeTruthy();
  const { channel } = await channelWith(app, slug, 'menu me');
  await page.goto(`/w/${slug}/c/${channel.id}`);
  await page.getByText('menu me', { exact: true }).tap();
  await page.getByRole('button', { name: 'More actions' }).tap();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();

  const size = page.viewportSize() ?? { width: 412, height: 839 };
  await page.setViewportSize({ width: size.width, height: size.height - 120 });
  await page.waitForTimeout(300);
  await expect(menu).toBeVisible();

  await page.setViewportSize({ width: size.width - 40, height: size.height - 120 });
  await expect(menu).toHaveCount(0);
});

type Point = { x: number; y: number };

/**
 * One finger on the touchscreen, as it sends its events: down, a few moves,
 * up. Split up so a test can look at the page while the finger is still down.
 */
async function finger(page: import('@playwright/test').Page, from: Point) {
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: Point) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [at] : [] });
  await touch('touchStart', from);
  let at = from;
  return {
    async moveTo(to: Point) {
      const steps = 10;
      for (let step = 1; step <= steps; step++) {
        await touch('touchMove', {
          x: at.x + ((to.x - at.x) * step) / steps,
          y: at.y + ((to.y - at.y) * step) / steps,
        });
      }
      at = to;
    },
    async lift() {
      // The finger rests before lifting, so the browser does not start a
      // fling: a tap during a fling only stops it, as on a real phone, and
      // the next step's tap would be swallowed.
      await page.waitForTimeout(120);
      await touch('touchEnd');
      await cdp.detach();
    },
  };
}

/** A finger drag from one point to another. */
async function swipe(page: import('@playwright/test').Page, from: Point, to: Point) {
  const hand = await finger(page, from);
  await hand.moveTo(to);
  await hand.lift();
}

/**
 * Lets the scroll container under `point` scroll sideways too, as a wide
 * row would. A swipe target owns sideways drags only if every scroller inside
 * it says so (`touch-pan-y`): a scroller hands panning back to the browser
 * for everything in it, so the target's own `touch-action` stops there. When
 * something in it could pan sideways, Chrome took the drag and cancelled the
 * swipe — in CI it did so without this help (Dec 12).
 */
async function letScrollSideways(page: import('@playwright/test').Page, point: Point) {
  const found = await page.evaluate(({ x, y }) => {
    let node = document.elementFromPoint(x, y);
    while (node && getComputedStyle(node).overflowY !== 'auto') node = node.parentElement;
    if (!(node instanceof HTMLElement)) return false;
    node.style.overflowX = 'auto';
    const wide = document.createElement('div');
    wide.style.cssText = 'width: 2000px; height: 1px';
    node.append(wide);
    return node.scrollWidth > node.clientWidth;
  }, point);
  expect(found, 'a sideways-scrolling container under the finger').toBe(true);
}

test('the drawer and the thread swipe away, and a short drag does not', async ({
  page,
  app,
  signedIn,
  slug,
}) => {
  expect(signedIn.email).toBeTruthy();
  const { channel } = await channelWith(app, slug, 'swipe me');
  await page.goto(`/w/${slug}/c/${channel.id}`);
  await expect(page.getByRole('heading', { name: 'Engineering' })).toBeVisible();
  const width = page.viewportSize()?.width ?? 400;

  // The drawer: it follows the finger, a short drag springs back, a full one
  // to the left closes it. The drag starts on a channel row in its list.
  const menu = page.getByRole('button', { name: 'Open navigation' });
  await menu.tap();
  const drawer = page.getByRole('dialog', { name: 'Navigation' });
  await expect(drawer).toBeVisible();
  // Measured once it has finished sliding in.
  await expect.poll(async () => (await drawer.boundingBox())?.x).toBe(0);
  const box = await drawer.boundingBox();
  const row = await drawer.getByRole('link', { name: 'Engineering' }).boundingBox();
  if (!box || !row) throw new Error('the drawer or its row has no box');
  const middle = { x: row.x + row.width * 0.7, y: row.y + row.height / 2 };
  await letScrollSideways(page, middle);

  const short = await finger(page, middle);
  await short.moveTo({ x: middle.x - 20, y: middle.y });
  await expect.poll(async () => (await drawer.boundingBox())?.x).toBeLessThan(box.x - 10);
  await short.lift();
  await expect(drawer).toBeVisible();
  await expect.poll(async () => (await drawer.boundingBox())?.x).toBe(box.x);

  await swipe(page, middle, { x: middle.x - 160, y: middle.y });
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await expect(drawer).toHaveCount(0);

  // The thread: it follows the finger, a vertical drag scrolls, a swipe to
  // the right closes it.
  await page.getByText('swipe me', { exact: true }).tap();
  await page.getByRole('button', { name: 'Reply in thread' }).tap();
  const thread = page.getByRole('complementary', { name: 'Thread' });
  await expect.poll(async () => (await thread.boundingBox())?.width).toBe(width);
  // Measured once it has finished sliding in.
  let settled = Number.NaN;
  await expect
    .poll(async () => {
      const x = (await thread.boundingBox())?.x ?? Number.NaN;
      const still = x === settled;
      settled = x;
      return still;
    })
    .toBe(true);
  const start = { x: width * 0.3, y: 300 };
  await letScrollSideways(page, start);
  await swipe(page, start, { x: start.x + 10, y: start.y + 150 });
  await expect(thread).toBeVisible();

  const right = await finger(page, start);
  await right.moveTo({ x: start.x + 40, y: start.y + 2 });
  await expect.poll(async () => (await thread.boundingBox())?.x).toBeGreaterThan(settled + 20);
  await right.moveTo({ x: start.x + 200, y: start.y + 10 });
  await right.lift();
  await expect(thread).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/c/${channel.id}$`));
});

test('a file preview swipes to the next file and down to close', async ({
  page,
  app,
  signedIn,
  slug,
}) => {
  expect(signedIn.email).toBeTruthy();
  const workspace = await app.createFirstWorkspace(slug);
  const channel = await app.createChannel(workspace.id, 'Engineering');
  await page.goto(`/w/${slug}/c/${channel.id}`);
  await page.setInputFiles('input[type="file"]', [
    { name: 'first.txt', mimeType: 'text/plain', buffer: Buffer.from('one') },
    { name: 'second.txt', mimeType: 'text/plain', buffer: Buffer.from('two!') },
  ]);
  await expect(page.getByText('second.txt')).toBeVisible();
  await page.getByRole('button', { name: 'Send message' }).tap();

  const open = page.getByRole('button', { name: /^first\.txt/ });
  await expect(open).toBeEnabled({ timeout: 15_000 });
  await open.tap();
  const first = page.getByRole('dialog', { name: 'Preview of first.txt' });
  await expect(first).toBeVisible();

  // The page header of the preview, clear of the file's own scrolling text.
  const width = page.viewportSize()?.width ?? 400;
  const top = { x: width * 0.6, y: 120 };
  await swipe(page, top, { x: top.x - 180, y: top.y });
  await expect(page.getByRole('dialog', { name: 'Preview of second.txt' })).toBeVisible();
  await swipe(page, top, { x: top.x + 180, y: top.y });
  await expect(first).toBeVisible();

  await swipe(page, top, { x: top.x, y: top.y + 220 });
  await expect(page.getByRole('dialog', { name: /^Preview of/ })).toHaveCount(0);
});

test('nothing sits under the notch or the home bar', async ({ page, app, signedIn, slug }) => {
  // The page draws under them (viewport-fit=cover), so the edges pad
  // themselves. Chrome reports no insets, so they are faked here at 30/20px.
  expect(signedIn.email).toBeTruthy();
  const { channel } = await channelWith(app, slug, 'edges');
  await page.goto(`/w/${slug}/c/${channel.id}`);
  await expect(page.getByRole('heading', { name: 'Engineering' })).toBeVisible();
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute(
    'content',
    /viewport-fit=cover/,
  );
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', {
    insets: { top: 30, bottom: 20, left: 0, right: 0 },
  });
  const height = page.viewportSize()?.height ?? 800;
  const search = page.getByRole('banner').getByRole('button', { name: /^Search/ });
  await expect.poll(async () => (await search.boundingBox())?.y ?? 0).toBeGreaterThanOrEqual(30);
  const composer = page.getByRole('textbox', { name: /Message Engineering/ });
  await expect
    .poll(async () => {
      const box = await composer.boundingBox();
      return box ? box.y + box.height : height;
    })
    .toBeLessThanOrEqual(height - 20);
  await cdp.detach();
});
