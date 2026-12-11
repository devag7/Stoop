import { expect, test } from '../fixtures';

/**
 * Slash commands in the composer.
 *
 * Each one is a keyboard route to something a menu already does, so what is
 * asserted is the effect where it lives — the member row, the channel's
 * membership, the message table — and, as importantly, what does *not* happen: a
 * command is never posted as a message, and a message that only starts with a
 * slash is never swallowed as a command.
 */
test.describe('slash commands', () => {
  test('the list narrows as you type and completes with Enter', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    await page.goto(`/w/${slug}/c/${channel.id}`);
    const box = page.getByRole('textbox', { name: /Message Engineering/ });

    await box.fill('/');
    const list = page.getByRole('listbox', { name: 'Commands' });
    await expect(list.getByText('/status')).toBeVisible();
    await expect(list.getByText('/shrug')).toBeVisible();

    await box.fill('/st');
    await expect(list.getByText('/status')).toBeVisible();
    await expect(list.getByText('/shrug')).toHaveCount(0);

    // Enter completes the name; it does not send half a command.
    await page.keyboard.press('Enter');
    await expect(box).toHaveValue('/status ');
    await expect(list).toHaveCount(0);
  });

  test('/status sets an emoji and words, and posts nothing', async ({
    page,
    app,
    db,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    await page.goto(`/w/${slug}/c/${channel.id}`);
    const box = page.getByRole('textbox', { name: /Message Engineering/ });

    await box.fill('/status :tada: shipped it');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('status').filter({ hasText: 'Status updated' })).toBeVisible();
    await expect(box).toHaveValue('');

    const [member] = await db`
      select status_emoji, status_text from members where workspace_id = ${workspace.id}
    `;
    expect(member).toMatchObject({ status_emoji: '🎉', status_text: 'shipped it' });

    const [posted] =
      await db`select count(*)::int as n from messages where channel_id = ${channel.id}`;
    expect(posted?.n).toBe(0);

    await box.fill('/status clear');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('status').filter({ hasText: 'Status cleared' })).toBeVisible();
    const [cleared] = await db`
      select status_emoji, status_text from members where workspace_id = ${workspace.id}
    `;
    expect(cleared).toMatchObject({ status_emoji: null, status_text: null });
  });

  test('/shrug posts the message with the shrug on it', async ({ page, app, signedIn, slug }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    await page.goto(`/w/${slug}/c/${channel.id}`);

    await page.getByRole('textbox', { name: /Message Engineering/ }).fill('/shrug no idea');
    await page.keyboard.press('Enter');
    await expect(page.getByText('no idea ¯\\_(ツ)_/¯')).toBeVisible();
  });

  test('/mute and /unmute change the channel, and offer only the way back', async ({
    page,
    app,
    db,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    await page.goto(`/w/${slug}/c/${channel.id}`);
    const box = page.getByRole('textbox', { name: /Message Engineering/ });
    const muted = async () => {
      const [row] = await db`select is_muted from channel_members where channel_id = ${channel.id}`;
      return row?.is_muted;
    };

    // Unmuted, so only /mute is offered.
    await box.fill('/');
    const list = page.getByRole('listbox', { name: 'Commands' });
    await expect(list.getByText('/mute')).toBeVisible();
    await expect(list.getByText('/unmute')).toHaveCount(0);

    await box.fill('/mute');
    await page.keyboard.press('Enter'); // completes
    await page.keyboard.press('Enter'); // runs
    await expect(page.getByRole('status').filter({ hasText: 'Muted' })).toBeVisible();
    await expect.poll(muted).toBe(true);

    await box.fill('/');
    await expect(list.getByText('/unmute')).toBeVisible();
    await expect(list.getByText('/mute', { exact: true })).toHaveCount(0);
  });

  test('/dnd pauses notifications, and a bad time says what works and keeps the text', async ({
    page,
    app,
    db,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    await page.goto(`/w/${slug}/c/${channel.id}`);
    const box = page.getByRole('textbox', { name: /Message Engineering/ });

    await box.fill('/dnd soon');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('status').filter({ hasText: '/dnd 30m' })).toBeVisible();
    await expect(box).toHaveValue('/dnd soon');

    await box.fill('/dnd 30m');
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('status').filter({ hasText: 'Notifications paused until' }),
    ).toBeVisible();
    const [member] = await db`
      select dnd_until > now() + interval '25 minutes' as paused
        from members where workspace_id = ${workspace.id}
    `;
    expect(member?.paused).toBe(true);
  });

  test('a message that merely starts with a slash is a message', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    await page.goto(`/w/${slug}/c/${channel.id}`);

    await page
      .getByRole('textbox', { name: /Message Engineering/ })
      .fill('/usr/local/bin is not on the path');
    await page.keyboard.press('Enter');
    await expect(page.getByText('/usr/local/bin is not on the path')).toBeVisible();
  });
});
