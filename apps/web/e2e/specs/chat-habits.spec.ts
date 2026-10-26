import { expect, test } from '../fixtures';

/**
 * The small habits people bring from Slack: Up arrow to fix a typo, and the
 * emoji you use most sitting where your hand already is.
 */
test.describe('chat habits', () => {
  test('Up arrow in an empty box opens your last message for editing, and Enter saves it', async ({
    page,
    app,
    db,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    await app.sendMessage(workspace.id, channel.id, 'an older message');
    await app.sendMessage(workspace.id, channel.id, 'teh deploy is done');

    await page.goto(`/w/${slug}/c/${channel.id}`);
    await expect(page.getByText('teh deploy is done')).toBeVisible();

    await page.getByRole('textbox', { name: /Message Engineering/ }).click();
    await page.keyboard.press('ArrowUp');

    // It is the *latest* one, in an edit box with its own words, ready to change.
    const editor = page.locator('form textarea');
    await expect(editor).toHaveValue('teh deploy is done');
    await expect(editor).toBeFocused();

    await editor.fill('the deploy is done');
    await page.keyboard.press('Enter');
    await expect(page.getByText('the deploy is done')).toBeVisible();
    await expect(page.getByText('teh deploy is done')).toHaveCount(0);

    await expect
      .poll(async () => {
        const [row] =
          await db`select body from messages where channel_id = ${channel.id} order by created_at desc limit 1`;
        return row?.body;
      })
      .toBe('the deploy is done');
  });

  test('Up arrow does nothing while there is text in the box', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    await app.sendMessage(workspace.id, channel.id, 'leave me be');

    await page.goto(`/w/${slug}/c/${channel.id}`);
    const box = page.getByRole('textbox', { name: /Message Engineering/ });
    await box.fill('half a thought');
    await page.keyboard.press('ArrowUp');
    await expect(page.locator('form textarea')).toHaveCount(0);
    await expect(box).toHaveValue('half a thought');
  });

  test('the emoji you use become your quick reactions', async ({ page, app, signedIn, slug }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    const first = await app.sendMessage(workspace.id, channel.id, 'first');
    const second = await app.sendMessage(workspace.id, channel.id, 'second');

    await page.goto(`/w/${slug}/c/${channel.id}`);

    // Before anything is used: the familiar three.
    const firstRow = page.locator(`[data-message-id="${first.id}"]`);
    await firstRow.hover();
    await expect(firstRow.getByRole('button', { name: 'React with thumbsup' })).toBeVisible();
    await expect(firstRow.getByRole('button', { name: 'React with fire' })).toHaveCount(0);

    // React with something else, through the picker…
    await firstRow.getByRole('button', { name: 'React with any emoji' }).click();
    await page.getByRole('button', { name: 'fire', exact: true }).click();

    // …and it is now the first thing offered on every message.
    const secondRow = page.locator(`[data-message-id="${second.id}"]`);
    await secondRow.hover();
    const quick = secondRow.getByRole('button', { name: /^React with / });
    await expect(quick.first()).toHaveAccessibleName('React with fire');
  });
});
