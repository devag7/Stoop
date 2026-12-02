import { expect, test } from '../fixtures';

/**
 * Touch screens have no hover.
 *
 * Every message action (react, reply, save, the ⋮ menu with edit, delete,
 * pin and remind) lived in a toolbar that only a mouse could reveal, so on a
 * phone none of them existed (found Dec 2). A tap on a message now shows it.
 */
test('a tap on a message shows its actions on a touch screen', async ({
  browser,
  page,
  app,
  signedIn,
  slug,
}) => {
  expect(signedIn.email).toBeTruthy();
  const workspace = await app.createFirstWorkspace(slug);
  const channel = await app.createChannel(workspace.id, 'Engineering');
  await app.sendMessage(workspace.id, channel.id, 'tap me');

  const context = await browser.newContext({
    storageState: await page.context().storageState(),
    hasTouch: true,
    isMobile: true,
    viewport: { width: 412, height: 915 },
  });
  const phone = await context.newPage();
  try {
    await phone.goto(`/w/${slug}/c/${channel.id}`);
    const message = phone.getByText('tap me', { exact: true });
    await expect(message).toBeVisible();

    const react = phone.getByRole('button', { name: 'React with thumbsup' });
    // The toolbar the button sits in is what fades in and out.
    const toolbar = react.locator('xpath=..');
    // Hidden until the message is chosen: nothing to tap yet.
    await expect(toolbar).toHaveCSS('opacity', '0');

    // Tapped where the toolbar will appear: its top right corner. The tap
    // must only select the message. Selecting on pointer-up let the tap's
    // own click land on the reaction that appeared under the finger
    // (found live, Dec 3).
    // The hidden toolbar still has a place on the page; tap right on the
    // first reaction's spot, which is part of the message while hidden.
    const spot = await react.boundingBox();
    if (!spot) throw new Error('the reaction button has no box');
    await phone.touchscreen.tap(spot.x + spot.width / 2, spot.y + spot.height / 2);
    await expect(toolbar).toHaveCSS('opacity', '1');
    await phone.waitForTimeout(500);
    await expect(phone.getByRole('button', { name: /, 1 reaction/ })).toHaveCount(0);
    await react.tap();
    await expect(phone.getByRole('button', { name: /thumbsup, 1 reaction/ })).toBeVisible({
      timeout: 10_000,
    });

    // A tap elsewhere lets go.
    await phone.getByRole('heading', { name: 'Engineering' }).tap();
    await expect(toolbar).toHaveCSS('opacity', '0');
  } finally {
    await context.close();
  }
});
