import { expect, test } from '../fixtures';

/**
 * The keyboard, end to end.
 *
 * The sheet that lists the shortcuts is reachable three ways and behaves like
 * a dialog (focus in, Escape out, focus back). Alt+↑/↓ walks the sidebar.
 * A thread opens onto its reply box and Escape closes it, handing focus back
 * to what opened it.
 */

test.describe('keyboard', () => {
  test('? and ⌘/ open the shortcut sheet, Escape closes it, and ? in a text box is just a ?', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Keys');

    await page.goto(`/w/${slug}/c/${channel.id}`);
    const box = page.getByRole('textbox', { name: /^Message/ });
    await expect(box).toBeEditable();

    // In the composer, ? is a question mark.
    await box.click();
    await page.keyboard.type('why?');
    await expect(box).toHaveValue('why?');
    const sheet = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    await expect(sheet).toBeHidden();

    // Outside a text box it opens the sheet, which is a real modal.
    await box.fill('');
    await page.getByRole('heading', { name: /Keys/ }).first().click();
    await expect(async () => {
      await page.keyboard.press('?');
      await expect(sheet).toBeVisible({ timeout: 1_000 });
    }).toPass();
    await expect(sheet.getByText('Next conversation with something new')).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Close' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();

    // ⌘/ (Ctrl+/ here) toggles it from inside the composer too.
    await box.click();
    await page.keyboard.press('Control+/');
    await expect(sheet).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    // Focus comes back to where it was.
    await expect(box).toBeFocused();

    // And from your menu, for anyone who does not know either key.
    await page.getByRole('button', { name: 'You', exact: true }).click();
    await page.getByRole('button', { name: /Keyboard shortcuts/ }).click();
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: 'Close' }).click();
    await expect(sheet).toBeHidden();
  });

  test('Alt+↓ and Alt+↑ walk the sidebar; Alt+Shift+↓ goes to what is unread', async ({
    page,
    app,
    db,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const alpha = await app.createChannel(workspace.id, 'Alpha');
    await app.createChannel(workspace.id, 'Bravo');
    const charlie = await app.createChannel(workspace.id, 'Charlie');
    await app.sendMessage(workspace.id, charlie.id, 'something new in charlie');
    await db`
      update channel_members set last_read_at = now() - interval '1 hour'
      where channel_id = ${charlie.id}::uuid
    `;

    await page.goto(`/w/${slug}/c/${alpha.id}`);
    const channels = page
      .getByRole('complementary', { name: 'Home navigation' })
      .locator('a[href*="/c/"]');
    await expect(channels.filter({ hasText: 'Charlie' })).toBeVisible();
    const order = (await channels.allTextContents()).map((text) => text.trim());
    const at = (name: string) => order.findIndex((text) => text.startsWith(name));
    const after = order[at('Alpha') + 1] ?? '';
    expect(after.length).toBeGreaterThan(0);

    const title = page.getByRole('heading', { level: 1 });
    await expect(title).toContainText('Alpha');

    await page.keyboard.press('Alt+ArrowDown');
    await expect(title).toContainText(after.split(/\s/)[0] ?? after);
    await page.keyboard.press('Alt+ArrowUp');
    await expect(title).toContainText('Alpha');

    // Shift: straight to the one with something new.
    await page.keyboard.press('Alt+Shift+ArrowDown');
    await expect(page).toHaveURL(new RegExp(`/c/${charlie.id}`));
    await expect(title).toContainText('Charlie');
  });

  test('a thread opens onto its reply box; Escape closes it and focus goes back', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Threads');
    await app.sendMessage(workspace.id, channel.id, 'what about the logo');

    await page.goto(`/w/${slug}/c/${channel.id}`);
    await page.getByText('what about the logo', { exact: true }).hover();
    const reply = page.getByRole('button', { name: 'Reply in thread' });
    await reply.click();

    const thread = page.getByRole('complementary', { name: 'Thread' });
    await expect(thread).toBeVisible();
    await expect(thread.getByRole('textbox', { name: /Message thread/ })).toBeFocused();

    // Escape in an empty reply box closes the thread…
    await page.keyboard.press('Escape');
    await expect(thread).toBeHidden();
    // …and focus returns to the button that opened it.
    await expect(reply).toBeFocused();

    // An edit inside the thread keeps its own Escape: it cancels the edit and
    // leaves the thread open.
    await reply.click();
    await expect(thread).toBeVisible();
    await thread.getByRole('textbox', { name: /Message thread/ }).fill('round, not square');
    await page.keyboard.press('Enter');
    const sent = thread.getByRole('article').filter({ hasText: 'round, not square' });
    await expect(sent).toBeVisible({ timeout: 10_000 });
    await sent.hover();
    await sent.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Edit message' }).click();
    const editor = thread.getByRole('textbox', { name: 'Edit message' });
    await expect(editor).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(editor).toBeHidden();
    await expect(thread).toBeVisible();
  });
});
