import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';

/**
 * What you can do to a message, and reading a long channel.
 *
 * These are the behaviours a screenshot cannot show: a link that lands on the
 * message, an unread position that actually moves in the database, a reminder
 * that is really stored, and history that keeps loading past the first page.
 */
test.describe('message actions', () => {
  // Reading the clipboard back is how "Link copied" is proven rather than assumed.
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

  async function openMenu(page: Page, messageId: string) {
    const row = page.locator(`[data-message-id="${messageId}"]`);
    await row.hover();
    await row.getByRole('button', { name: 'More actions' }).click();
  }

  test('the toolbar holds the four things done most, and ⋯ holds the rest', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    // Seven controls on every hovered row was a wall of choices. Four and a
    // ⋯ keeps the common path one click away and everything else reachable.
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    const message = await app.sendMessage(workspace.id, channel.id, 'ship it?');

    await page.goto(`/w/${slug}/c/${channel.id}`);
    const row = page.locator(`[data-message-id="${message.id}"]`);
    await row.hover();
    const toolbar = row.getByRole('button', { name: 'Reply in thread' }).locator('xpath=..');
    const names = await toolbar
      .getByRole('button')
      .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label')));
    expect(names).toEqual([
      'React with thumbsup',
      'React with any emoji',
      'Reply in thread',
      'Save for later',
      'More actions',
    ]);

    await row.getByRole('button', { name: 'More actions' }).click();
    for (const name of [
      'React with eyes',
      'React with tada',
      'Mark unread',
      'Remind me about this',
      'Copy link',
      'Pin to channel',
      'Edit message',
      'Delete message',
    ]) {
      await expect(page.getByRole('menuitem', { name })).toBeVisible();
    }
    // What it says is what a screen reader calls it (it read ":eyes:").
    await expect(page.getByRole('menuitem', { name: 'React with eyes' })).toContainText(
      'React with eyes',
    );
    await page.getByRole('menuitem', { name: 'React with tada' }).click();
    await expect(row.getByRole('button', { name: /tada, 1 reaction/ })).toBeVisible();
  });

  test('copy link gives a permalink that scrolls to and marks the message', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    await app.sendMessage(workspace.id, channel.id, 'first message');
    const target = await app.sendMessage(workspace.id, channel.id, 'the one we link to');
    await app.sendMessage(workspace.id, channel.id, 'third message');

    await page.goto(`/w/${slug}/c/${channel.id}`);
    await openMenu(page, target.id);
    await page.getByRole('menuitem', { name: 'Copy link' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Link copied' })).toBeVisible();

    const link = await page.evaluate(() => navigator.clipboard.readText());
    expect(link).toContain(`/w/${slug}/c/${channel.id}`);
    expect(link).toContain(`m=${target.id}`);

    // A fresh load of the link: the message is marked, and the mark fades.
    await page.goto(link);
    const row = page.locator(`[data-message-id="${target.id}"]`);
    await expect(row).toHaveClass(/bg-warning-bg/);
    await expect(row).not.toHaveClass(/bg-warning-bg/, { timeout: 8_000 });
  });

  test('mark unread moves the read position to just before that message', async ({
    page,
    app,
    db,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    await app.sendMessage(workspace.id, channel.id, 'read me');
    const target = await app.sendMessage(workspace.id, channel.id, 'come back to this');

    await page.goto(`/w/${slug}/c/${channel.id}`);
    await expect(page.getByText('come back to this')).toBeVisible();

    await openMenu(page, target.id);
    await page.getByRole('menuitem', { name: 'Mark unread' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Marked unread' })).toBeVisible();

    // Proven where it lives: the read position is now earlier than the message.
    // Unread is `last_message_at > last_read_at`, so this is what makes the
    // channel bold in the sidebar and puts the divider above the message.
    await expect
      .poll(async () => {
        const [row] = await db`
          select cm.last_read_at < m.created_at as unread
            from channel_members cm
            join messages m on m.id = ${target.id}
           where cm.channel_id = ${channel.id}
        `;
        return row?.unread;
      })
      .toBe(true);
  });

  test('remind me stores a reminder on the message, and says when', async ({
    page,
    app,
    db,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    const target = await app.sendMessage(workspace.id, channel.id, 'follow up on the invoice');

    await page.goto(`/w/${slug}/c/${channel.id}`);
    await openMenu(page, target.id);
    await page.getByRole('menuitem', { name: 'Remind me about this' }).click();
    await page.getByRole('menuitem', { name: /In 1 hour/ }).click();

    await expect(
      page.getByRole('status').filter({ hasText: 'We’ll remind you about this message' }),
    ).toBeVisible();

    const [saved] = await db`
      select remind_at > now() + interval '55 minutes' as later
        from saved_items where message_id = ${target.id}
    `;
    expect(saved?.later).toBe(true);
  });

  test('the menu is reachable and operable from the keyboard', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    const target = await app.sendMessage(workspace.id, channel.id, 'keyboard only');

    await page.goto(`/w/${slug}/c/${channel.id}`);
    await openMenu(page, target.id);

    // Focus lands on the first item (the next quick reaction), arrows move,
    // Escape closes and hands focus back.
    await expect(page.getByRole('menuitem', { name: 'React with eyes' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitem', { name: 'React with tada' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitem', { name: 'Mark unread' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(
      page
        .locator(`[data-message-id="${target.id}"]`)
        .getByRole('button', { name: 'More actions' }),
    ).toBeFocused();
  });

  test('delete asks first, and Cancel keeps the message', async ({
    page,
    app,
    db,
    signedIn,
    slug,
  }) => {
    // "Delete message…" promised a question and deleted at once (Dec 3).
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    const target = await app.sendMessage(workspace.id, channel.id, 'think twice');
    await page.goto(`/w/${slug}/c/${channel.id}`);

    await openMenu(page, target.id);
    await page.getByRole('menuitem', { name: 'Delete message…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete this message?' });
    await expect(dialog).toBeVisible();
    // Focus starts on Cancel, so an Enter out of habit deletes nothing.
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.getByText('think twice')).toBeVisible();

    await openMenu(page, target.id);
    await page.getByRole('menuitem', { name: 'Delete message…' }).click();
    await dialog.getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByText('think twice')).toHaveCount(0);
    const [row] = await db`select deleted_at from messages where id = ${target.id}`;
    expect(row?.deleted_at).not.toBeNull();
  });

  test('a pin that fails says why, and saving says it saved', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    // Failures were silent: the menu closed and nothing changed (Dec 3).
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    const target = await app.sendMessage(workspace.id, channel.id, 'pin me');
    await page.goto(`/w/${slug}/c/${channel.id}`);

    await page.route(/\/api\/trpc\/[^?]*message\.setPinned/, (route) =>
      route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify([
          {
            error: {
              json: {
                message: 'This channel is archived.',
                code: -32009,
                data: { code: 'CONFLICT', httpStatus: 409 },
              },
            },
          },
        ]),
      }),
    );
    await openMenu(page, target.id);
    await page.getByRole('menuitem', { name: 'Pin to channel' }).click();
    await expect(
      page.getByRole('status').filter({ hasText: 'Couldn’t pin the message' }),
    ).toContainText('This channel is archived.');

    const row = page.locator(`[data-message-id="${target.id}"]`);
    await row.hover();
    await row.getByRole('button', { name: 'Save for later' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Saved for later' })).toBeVisible();
  });

  test('a thread reply can be reacted to, edited and deleted from the thread', async ({
    page,
    app,
    db,
    signedIn,
    slug,
  }) => {
    // Replies could only be read: no toolbar, no menu (found Dec 2).
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    const root = await app.sendMessage(workspace.id, channel.id, 'who owns the release?');
    const reply = await app.call<{ id: string }>('message.send', {
      workspaceId: workspace.id,
      replyToMessageId: root.id,
      body: 'I do, for now',
    });

    await page.goto(`/w/${slug}/c/${channel.id}`);
    await page.getByText('who owns the release?', { exact: true }).hover();
    await page.getByRole('button', { name: 'Reply in thread' }).click();
    const thread = page.getByRole('complementary', { name: 'Thread' });
    const row = thread.locator(`[data-message-id="${reply.id}"]`);
    await expect(row.getByText('I do, for now')).toBeVisible();

    // The second quick reaction lives in ⋯, under the same name.
    await row.hover();
    await row.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'React with eyes' }).click();
    await expect(row.getByRole('button', { name: /eyes, 1 reaction/ })).toBeVisible();

    await row.hover();
    await row.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Edit message' }).click();
    const editor = row.getByRole('textbox');
    await editor.fill('I do, until Friday');
    await editor.press('Enter');
    await expect(row.getByText('I do, until Friday')).toBeVisible();

    await row.hover();
    await row.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Delete message…' }).click();
    await page
      .getByRole('dialog', { name: 'Delete this message?' })
      .getByRole('button', { name: 'Delete' })
      .click();
    await expect(thread.getByText('I do, until Friday')).toHaveCount(0);
    // Its root no longer offers "1 reply" onto an empty thread.
    await expect(page.getByRole('button', { name: /1 reply/ })).toHaveCount(0);

    const [stored] = await db`select body, deleted_at from messages where id = ${reply.id}`;
    expect(stored?.body).toBe('I do, until Friday');
    expect(stored?.deleted_at).not.toBeNull();
    const reactions = await db`select emoji from reactions where message_id = ${reply.id}`;
    expect(reactions.map((reaction) => reaction.emoji)).toEqual(['eyes']);
  });
});

test.describe('long channels', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

  test('history loads past the first page, and a link reaches an old message', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    test.setTimeout(120_000);
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');

    // More than one page (fifty), so the oldest messages are genuinely off screen.
    const first = await app.sendMessage(workspace.id, channel.id, 'message 001');
    for (let index = 2; index <= 62; index++) {
      await app.sendMessage(workspace.id, channel.id, `message ${String(index).padStart(3, '0')}`);
    }

    await page.goto(`/w/${slug}/c/${channel.id}`);
    await expect(page.getByText('message 062')).toBeVisible();
    // The oldest is not in the first page…
    await expect(page.getByText('message 001')).toHaveCount(0);
    // …and the channel does not claim to be at its beginning.
    await expect(page.getByText(/very beginning of the #Engineering/)).toHaveCount(0);

    await page.getByRole('button', { name: /Load earlier messages/ }).click();
    await expect(page.getByText('message 001')).toBeAttached({ timeout: 15_000 });
    await expect(page.getByText(/very beginning of the #Engineering/)).toBeVisible();

    // A link to the oldest message, opened cold, walks history back to it.
    await page.goto(`/w/${slug}/c/${channel.id}?m=${first.id}`);
    await expect(page.locator(`[data-message-id="${first.id}"]`)).toHaveClass(/bg-warning-bg/, {
      timeout: 15_000,
    });
  });
});
