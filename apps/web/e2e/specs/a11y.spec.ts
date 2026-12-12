import { expect, test } from '../fixtures';

/**
 * Keyboard and screen-reader behaviour of the overlays (audit, Dec 11).
 *
 * Each overlay moves focus in when it opens, keeps the page behind out of
 * reach where it covers it, says whether it is open, and gives focus back to
 * what opened it when it closes.
 */

test.describe('overlays', () => {
  test('the channel ⋯ menu: focus in, arrows between items, Escape back to ⋯', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Menus');

    await page.goto(`/w/${slug}/c/${channel.id}`);
    const trigger = page.getByRole('button', { name: 'Channel settings' });
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');

    const menu = page.getByRole('menu', { name: 'Channel settings' });
    const items = menu.locator('[role="menuitem"], [role="menuitemradio"]');
    await expect(items.first()).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(items.nth(1)).toBeFocused();
    await page.keyboard.press('End');
    await expect(items.last()).toBeFocused();
    // The notification level reads as a choice of three, with one checked.
    await expect(menu.getByRole('menuitemradio', { checked: true })).toHaveCount(1);

    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test('search is a modal: Escape from a result closes it and focus returns', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    await app.createChannel(workspace.id, 'modal-room');

    await page.goto(`/w/${slug}`);
    const open = page.getByRole('banner').getByRole('button', { name: /^Search/ });
    const dialog = page.getByRole('dialog', { name: 'Search' });
    await expect(async () => {
      await open.click();
      await expect(dialog).toBeVisible({ timeout: 1_000 });
    }).toPass();
    await expect(dialog.getByRole('textbox', { name: 'Search' })).toBeFocused();

    await dialog.getByRole('textbox', { name: 'Search' }).fill('modal');
    const result = dialog.getByRole('listitem').getByRole('button').first();
    await expect(result).toBeVisible();
    await expect(result).toHaveAttribute('aria-current', 'true');
    // Escape from anywhere inside, not only from the box.
    await result.focus();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
  });

  test('@ opens a listbox the message box points at, and ↓ moves the active option', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Mentions');

    await page.goto(`/w/${slug}/c/${channel.id}`);
    const box = page.getByRole('textbox', { name: /^Message/ });
    await expect(box).toBeEditable();
    await expect(box).toHaveAttribute('aria-expanded', 'false');
    await box.click();
    await page.keyboard.type('@');

    const list = page.getByRole('listbox', { name: 'People and teams' });
    await expect(list).toBeVisible();
    await expect(box).toHaveAttribute('aria-expanded', 'true');
    await expect(box).toHaveAttribute('aria-controls', (await list.getAttribute('id')) ?? '');
    const options = list.getByRole('option');
    const first = await options.first().getAttribute('id');
    await expect(box).toHaveAttribute('aria-activedescendant', first ?? '');
    await expect(options.first()).toHaveAttribute('aria-selected', 'true');

    if ((await options.count()) > 1) {
      await page.keyboard.press('ArrowDown');
      const second = await options.nth(1).getAttribute('id');
      await expect(box).toHaveAttribute('aria-activedescendant', second ?? '');
    }

    // A click on an option picks it (the press keeps the caret in the box).
    await options.first().click();
    await expect(list).toBeHidden();
    await expect(box).toHaveValue(/^@.+ $/);
    await expect(box).toBeFocused();
  });

  test.describe('on a phone-sized screen', () => {
    test.use({ viewport: { width: 390, height: 800 } });

    test('the navigation drawer is a modal: focus in, page inert, Escape back to the menu button', async ({
      page,
      app,
      signedIn,
      slug,
    }) => {
      expect(signedIn.email).toBeTruthy();
      const workspace = await app.createFirstWorkspace(slug);
      const channel = await app.createChannel(workspace.id, 'Drawer');

      await page.goto(`/w/${slug}/c/${channel.id}`);
      // The sidebar's list has loaded (it is in the page, hidden, until opened).
      await expect(page.locator('aside a[aria-current="page"]')).toHaveCount(1);
      const menu = page.getByRole('button', { name: 'Open navigation' });
      const drawer = page.getByRole('dialog', { name: 'Navigation' });
      await expect(async () => {
        await menu.click();
        await expect(drawer).toBeVisible({ timeout: 1_000 });
      }).toPass();

      // Focus is inside, on the conversation you are in.
      await expect(drawer.getByRole('link', { name: 'Drawer' })).toBeFocused();
      await expect(page.getByRole('main')).toHaveAttribute('inert', '');

      await page.keyboard.press('Escape');
      await expect(drawer).toBeHidden();
      await expect(page.getByRole('main')).not.toHaveAttribute('inert', '');
      await expect(page.getByRole('button', { name: 'Open navigation' })).toBeFocused();
    });
  });
});
