import { expect, test } from '../fixtures';

/**
 * Chat.
 *
 * The assertions that matter are the ones a unit test cannot make: that a
 * message typed in one browser reaches another without a reload, and that a
 * private channel is genuinely absent for someone who is not in it rather than
 * merely hidden by the interface.
 */
test.describe('chat', () => {
  test('a message sent in one browser appears in another', async ({
    page,
    browser,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');

    await page.goto(`/w/${slug}/c/${channel.id}`);
    await expect(page.getByRole('heading', { name: 'Engineering' })).toBeVisible();

    // A second tab in the same session, which is the shape of "the same person
    // on two devices" and the cheapest way to prove the socket carried it.
    const second = await browser.newPage({ storageState: await page.context().storageState() });
    await second.goto(`/w/${slug}/c/${channel.id}`);
    await expect(second.getByRole('heading', { name: 'Engineering' })).toBeVisible();

    await page.getByRole('textbox', { name: /Message Engineering/ }).fill('the boiler is lit');
    await page.keyboard.press('Enter');

    // No reload anywhere in this test. If the socket did not deliver it, this
    // is what fails.
    await expect(second.getByText('the boiler is lit')).toBeVisible({ timeout: 10_000 });
    await second.close();
  });

  test('a message survives a reload, so it was actually written', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');

    await page.goto(`/w/${slug}/c/${channel.id}`);
    await page.getByRole('textbox', { name: /Message Engineering/ }).fill('ship it');
    await page.keyboard.press('Enter');
    await expect(page.getByText('ship it')).toBeVisible();

    // The composer clears optimistically, so the only proof the write landed is
    // reading it back from the server.
    await page.reload();
    await expect(page.getByText('ship it')).toBeVisible();
  });

  test('a private channel the caller is not in does not exist as far as they can tell', async ({
    page,
    app,
    db,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);

    // Written straight to the table, so the caller is a member of the workspace
    // and genuinely not a member of the channel — which is the arrangement
    // row-level security cannot tell apart, since the policy scopes to the
    // workspace and stops there.
    //
    // Seeded rather than asserted through a fake, because the visibility
    // predicate is SQL and the bug it shipped with was a SQL syntax error that
    // every unit test happily reported as correct.
    const [hidden] = await db`
      insert into channels (workspace_id, type, name, slug)
      values (${workspace.id}, 'private', 'Founders', 'founders')
      returning id
    `;
    expect(hidden?.id).toBeTruthy();
    await db`
      insert into threads (workspace_id, owner_type, owner_channel_id)
      values (${workspace.id}, 'channel', ${hidden?.id})
    `;

    await page.goto(`/w/${slug}/c`);
    await expect(page.getByRole('heading', { name: 'Channels' })).toBeVisible();
    await expect(page.getByText('Founders')).toHaveCount(0);

    // And it is not merely hidden by the interface: asking for it by id is the
    // same answer as asking for a channel that was never created.
    await page.goto(`/w/${slug}/c/${hidden?.id}`);
    await expect(page.getByText('Channel not found')).toBeVisible();
  });

  test('a channel is reachable from the navigation and opens from it', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    await app.createChannel(workspace.id, 'Engineering');

    // Both tiers, in the order a person uses them: the rail picks the section,
    // the column picks the thing. Channels live under Home, as they do in
    // Slack — so the rail's Home, then the channel in its sidebar.
    await page.goto(`/w/${slug}/d`);
    await page
      .getByRole('navigation', { name: 'Sections' })
      .getByRole('link', { name: 'Home' })
      .click();

    const sidebar = page.getByRole('complementary');
    await sidebar.getByRole('link', { name: 'Engineering' }).click();

    await expect(page).toHaveURL(/\/c\//);
    await expect(page.getByRole('heading', { name: 'Engineering' })).toBeVisible();
  });

  test('a reaction toggles rather than stacking up', async ({ page, app, signedIn, slug }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    await app.sendMessage(workspace.id, channel.id, 'ship it');

    await page.goto(`/w/${slug}/c/${channel.id}`);
    const message = page.getByText('ship it', { exact: true });
    await message.hover();
    await page.getByRole('button', { name: 'React with thumbsup' }).click();

    const chip = page.getByRole('button', { name: /thumbsup, 1 reaction/ });
    await expect(chip).toBeVisible({ timeout: 10_000 });
    await expect(chip).toHaveAttribute('aria-pressed', 'true');

    // A second click removes it. Two separate verbs would let a double click
    // hit the unique index instead.
    await chip.click();
    await expect(page.getByRole('button', { name: /thumbsup, / })).toHaveCount(0, {
      timeout: 10_000,
    });
  });

  test('a reply opens a thread beside the conversation', async ({ page, app, signedIn, slug }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    await app.sendMessage(workspace.id, channel.id, 'who is picking this up');

    await page.goto(`/w/${slug}/c/${channel.id}`);
    await page.getByText('who is picking this up', { exact: true }).hover();
    await page.getByRole('button', { name: 'Reply in thread' }).click();

    // Beside, not over: a thread in a dialog hides the conversation the reply
    // is being written against.
    await expect(page.getByRole('heading', { name: 'Thread' })).toBeVisible();
    await expect(page.getByText('No replies yet')).toBeVisible();

    await page.getByRole('textbox', { name: /Message thread/ }).fill('I will');
    await page.keyboard.press('Enter');
    await expect(page.getByText('I will')).toBeVisible({ timeout: 10_000 });

    // And the root now says so, without a reload.
    await expect(page.getByRole('button', { name: '1 reply' })).toBeVisible({ timeout: 10_000 });
  });

  test('a file uploads to storage and appears on the message', async ({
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

    // The bytes go browser → MinIO with a signed URL; nothing about this path
    // passes through the API, which is what this test is really checking.
    await page.getByRole('textbox', { name: /Message Engineering/ }).fill('here is the trace');
    await page.setInputFiles('input[type="file"]', {
      name: 'trace.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('a stack trace'),
    });
    await expect(page.getByText('trace.txt')).toBeVisible();
    await page.keyboard.press('Enter');

    await expect(page.getByText('13 B')).toBeVisible({ timeout: 15_000 });

    // Recorded against the message, in this workspace, with a key that is not
    // the file name.
    const rows = await db`
      select storage_key, file_name, size_bytes
      from attachments
      where workspace_id = ${workspace.id}
    `;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.file_name).toBe('trace.txt');
    expect(String(rows[0]?.storage_key)).toContain(workspace.id);
    expect(String(rows[0]?.storage_key)).not.toContain('trace.txt');
  });

  test('a file reaches the other browser without a reload', async ({
    page,
    browser,
    app,
    signedIn,
    slug,
  }) => {
    // The message is written before its file is uploaded, so the event that
    // announced it carried no file. Found on the first live deploy (Dec 2):
    // only the sender saw the file until everyone else reloaded.
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');

    await page.goto(`/w/${slug}/c/${channel.id}`);
    const second = await browser.newPage({ storageState: await page.context().storageState() });
    try {
      await second.goto(`/w/${slug}/c/${channel.id}`);
      await expect(second.getByRole('heading', { name: 'Engineering' })).toBeVisible();

      await page.getByRole('textbox', { name: /Message Engineering/ }).fill('the logs');
      await page.setInputFiles('input[type="file"]', {
        name: 'server.log',
        mimeType: 'text/plain',
        buffer: Buffer.from('boot ok'),
      });
      await expect(page.getByText('server.log')).toBeVisible();
      await page.keyboard.press('Enter');

      await expect(second.getByText('server.log')).toBeVisible({ timeout: 15_000 });
    } finally {
      await second.close();
    }
  });

  test('Enter sends a file straight after attaching it', async ({ page, app, signedIn, slug }) => {
    // Picking a file left the focus on the attach button, so Enter opened the
    // file picker again instead of sending.
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    await page.goto(`/w/${slug}/c/${channel.id}`);

    const box = page.getByRole('textbox', { name: /Message Engineering/ });
    await box.fill('the screenshot');
    // Where a person's focus is after using the button and the file dialog.
    await page.getByRole('button', { name: 'Attach a file' }).focus();
    await page.setInputFiles('input[type="file"]', {
      name: 'shot.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('pixels'),
    });
    await expect(page.getByText('shot.txt')).toBeVisible();
    await expect(box).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(page.getByText('6 B')).toBeVisible({ timeout: 15_000 });
    await expect(box).toHaveValue('');
  });

  test('Enter pressed while a message is still sending sends exactly what was typed', async ({
    page,
    app,
    db,
    signedIn,
    slug,
  }) => {
    // Hosted, others see a message before the sender's request returns, and a
    // file upload takes seconds, so a quick follow-up lands while the first is
    // "sending". That Enter was first dropped (the text sat unsent), then sent
    // whatever the box held later, splitting words still being typed across
    // two messages. Both found on the live site, Dec 2.
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    await page.goto(`/w/${slug}/c/${channel.id}`);

    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    await page.route(/\/api\/trpc\/[^?]*message\.send/, async (route) => {
      if (calls++ === 0) await held;
      await route.continue();
    });

    const box = page.getByRole('textbox', { name: /Message Engineering/ });
    await box.fill('first thought');
    await page.keyboard.press('Enter');
    await box.pressSequentially('second thought');
    await page.keyboard.press('Enter');
    // Still typing, no Enter yet, while the first is held.
    await box.pressSequentially('still typing');
    // Both show as on their way, in order, while the first is held.
    await expect(page.locator('[data-pending]')).toHaveCount(2);
    await expect(page.locator('[data-pending]').first()).toContainText('first thought');
    release();

    // The stored message, not its "Sending…" stand-in.
    await expect(
      page.getByRole('article').getByText('second thought', { exact: true }),
    ).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.locator('[data-pending]')).toHaveCount(0);
    // Unsent words stay in the box, whole.
    await expect(box).toHaveValue('still typing');
    const rows = await db`
      select body from messages
      where workspace_id = ${workspace.id} and deleted_at is null
      order by created_at
    `;
    expect(rows.map((row) => row.body)).toEqual(['first thought', 'second thought']);
  });
  test('a message shows as sending at once, then as itself, once', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    // The box emptied on Enter and nothing appeared until the server
    // answered, so on a slow connection the words simply vanished (Dec 2).
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    await page.goto(`/w/${slug}/c/${channel.id}`);

    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(/\/api\/trpc\/[^?]*message\.send/, async (route) => {
      await held;
      await route.continue();
    });

    const box = page.getByRole('textbox', { name: /Message Engineering/ });
    await box.fill('on its way');
    await page.keyboard.press('Enter');
    await expect(box).toHaveValue('');
    const sending = page.locator('[data-pending]');
    await expect(sending).toContainText('on its way');
    await expect(sending).toContainText('Sending…');

    release();
    await expect(page.getByRole('article').getByText('on its way')).toBeVisible();
    await expect(sending).toHaveCount(0);
    await expect(page.getByText('on its way', { exact: true })).toHaveCount(1);
  });

  test('a first thread reply shows as sending at once, too', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    await app.sendMessage(workspace.id, channel.id, 'who owns the release?');
    await page.goto(`/w/${slug}/c/${channel.id}`);
    await page.getByText('who owns the release?', { exact: true }).hover();
    await page.getByRole('button', { name: 'Reply in thread' }).click();
    const thread = page.getByRole('complementary', { name: 'Thread' });
    await expect(thread.getByText('No replies yet')).toBeVisible();

    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(/\/api\/trpc\/[^?]*message\.send/, async (route) => {
      await held;
      await route.continue();
    });
    const box = thread.getByRole('textbox');
    await box.fill('I do');
    await box.press('Enter');
    await expect(thread.locator('[data-pending]')).toContainText('Sending…');

    release();
    await expect(thread.getByRole('article').getByText('I do', { exact: true })).toBeVisible();
    await expect(thread.locator('[data-pending]')).toHaveCount(0);
  });

  test('a send that fails puts the words back, ahead of anything typed since', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    await page.goto(`/w/${slug}/c/${channel.id}`);

    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(/\/api\/trpc\/[^?]*message\.send/, async (route) => {
      await held;
      await route.abort('connectionreset');
    });

    const box = page.getByRole('textbox', { name: /Message Engineering/ });
    await box.fill('lost in transit');
    await page.keyboard.press('Enter');
    await box.pressSequentially('meanwhile');
    release();

    await expect(box).toHaveValue('lost in transit\nmeanwhile', { timeout: 15_000 });
    // And says so: the words reappearing was the only sign anything went wrong.
    const why = page.getByRole('alert').filter({ hasText: 'Couldn’t send' });
    await expect(why).toContainText('connection');
    // Sending again clears it.
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(why).toHaveCount(0);
    await expect(page.getByRole('article').getByText('meanwhile')).toBeVisible();
  });

  test('a channel whose messages fail to load says so and retries', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    // A failed first load used to look like an empty channel (Dec 3).
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    await app.sendMessage(workspace.id, channel.id, 'still here');

    let failing = true;
    await page.route(/\/api\/trpc\/[^?]*message\.list/, async (route) => {
      const response = await route.fetch();
      if (!failing) return route.fulfill({ response });
      // Only the message list fails; the rest of the batch answers as usual.
      const paths = new URL(route.request().url()).pathname.split('/').at(-1)?.split(',') ?? [];
      const results = (await response.json()) as unknown[];
      const broken = results.map((result, index) =>
        paths[index] === 'message.list'
          ? {
              error: {
                json: {
                  message: 'Internal error',
                  code: -32603,
                  data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500 },
                },
              },
            }
          : result,
      );
      await route.fulfill({ response, status: 207, json: broken });
    });

    await page.goto(`/w/${slug}/c/${channel.id}`);
    const failed = page.getByRole('alert').filter({ hasText: 'Couldn’t load messages' });
    await expect(failed).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('This is the very beginning')).toHaveCount(0);

    failing = false;
    await failed.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByText('still here')).toBeVisible();
    await expect(failed).toHaveCount(0);
  });
  test('a file attached to a thread reply arrives with the reply', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    // The thread's composer offered an attach button, but the reply arrived
    // as just the file's name, with no file (found Dec 2).
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    await app.sendMessage(workspace.id, channel.id, 'logs please');

    await page.goto(`/w/${slug}/c/${channel.id}`);
    await page.getByText('logs please', { exact: true }).hover();
    await page.getByRole('button', { name: 'Reply in thread' }).click();
    const thread = page.getByRole('complementary', { name: 'Thread' });
    await expect(thread.getByText('No replies yet')).toBeVisible();

    await thread.getByRole('textbox', { name: /Message thread/ }).fill('here they are');
    await thread.locator('input[type="file"]').setInputFiles({
      name: 'crash.log',
      mimeType: 'text/plain',
      buffer: Buffer.from('segfault'),
    });
    await expect(thread.getByText('crash.log')).toBeVisible();
    await thread.getByRole('textbox', { name: /Message thread/ }).press('Enter');

    // The size is only shown once the stored file is listed on the reply.
    await expect(thread.getByText('8 B')).toBeVisible({ timeout: 15_000 });
  });
});

test.describe('day dividers', () => {
  // Fixed so the divider's date label does not depend on the machine.
  test.use({ timezoneId: 'UTC', locale: 'en-US' });

  test('a day divider appears at midnight even inside one person’s run of messages', async ({
    page,
    app,
    db,
    signedIn,
    slug,
  }) => {
    // Messages from one author within five minutes are drawn as one block,
    // and the block ignored the date: 23:58 and 00:01 read as one day.
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    const late = await app.sendMessage(workspace.id, channel.id, 'shipping it tonight');
    const early = await app.sendMessage(workspace.id, channel.id, 'shipped, all green');
    await db`update messages set created_at = '2026-03-14T23:58:00Z' where id = ${late.id}`;
    await db`update messages set created_at = '2026-03-15T00:01:00Z' where id = ${early.id}`;

    await page.goto(`/w/${slug}/c/${channel.id}`);
    await expect(page.getByText('shipped, all green')).toBeVisible();
    await expect(page.getByText('Saturday, March 14', { exact: true })).toBeVisible();
    await expect(page.getByText('Sunday, March 15', { exact: true })).toBeVisible();
  });
});
