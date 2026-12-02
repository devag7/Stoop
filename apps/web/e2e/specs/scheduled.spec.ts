import { expect, test } from '../fixtures';

/**
 * The server's own clock: messages that go out at a time, and reminders that
 * arrive when they come due.
 *
 * The timer runs in the API process every few seconds, so these tests wait on
 * real time — a message scheduled six seconds out is posted by the next pass
 * after that. What they prove is what a unit test cannot: that the row the UI
 * writes is the row the timer claims, that the message reaches an open tab
 * without a reload, and that a failure lands somewhere a person will see it.
 */
const SECOND = 1000;

test.describe('send later', () => {
  test('a scheduled message is posted at its time, and appears without a reload', async ({
    page,
    app,
    db,
    signedIn,
    slug,
  }) => {
    test.setTimeout(90 * SECOND);
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');

    const created = await app.call<{ id: string }>('scheduledMessage.create', {
      workspaceId: workspace.id,
      channelId: channel.id,
      body: 'standup notes are in the doc',
      // Far enough out for the two page loads below to finish first. At six
      // seconds, a busy full-suite run (Dec 3) loaded them after it had been
      // posted, and the "not yet" check below failed on a correct app.
      sendAt: new Date(Date.now() + 15 * SECOND).toISOString(),
    });

    // While it waits, it is on the Scheduled tab and nowhere in the channel.
    await page.goto(`/w/${slug}/drafts`);
    await expect(page.getByText('standup notes are in the doc')).toBeVisible();
    // The row names where it is going. (Scoped to the list: the sidebar has the channel too.)
    await expect(page.getByRole('main').getByRole('link', { name: '#Engineering' })).toBeVisible();

    await page.goto(`/w/${slug}/c/${channel.id}`);
    await expect(page.getByRole('heading', { name: 'Engineering' })).toBeVisible();
    // Not yet a message. (Checked once, early: it is due in fifteen seconds.)
    expect(await page.getByText('standup notes are in the doc').count()).toBe(0);

    // Then the timer posts it, and the open tab shows it with no reload.
    await expect(page.getByText('standup notes are in the doc')).toBeVisible({
      timeout: 45 * SECOND,
    });

    await expect
      .poll(async () => {
        const [row] = await db`
          select status, sent_message_id is not null as posted
            from scheduled_messages where id = ${created.id}
        `;
        return `${row?.status}:${row?.posted}`;
      })
      .toBe('sent:true');
  });

  test('a message that can no longer be posted fails where the author will see it', async ({
    page,
    app,
    db,
    signedIn,
    slug,
  }) => {
    test.setTimeout(90 * SECOND);
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');

    const created = await app.call<{ id: string }>('scheduledMessage.create', {
      workspaceId: workspace.id,
      channelId: channel.id,
      body: 'this will not go out',
      sendAt: new Date(Date.now() + 6 * SECOND).toISOString(),
    });

    // The author leaves the channel before it is due. A scheduled message is held
    // to the rules of the moment it is *sent*, so this must fail rather than post
    // somewhere they could no longer speak.
    await db`update channel_members set left_at = now() where channel_id = ${channel.id}`;

    await expect
      .poll(
        async () => {
          const [row] =
            await db`select status, error from scheduled_messages where id = ${created.id}`;
          return row?.status;
        },
        { timeout: 45 * SECOND },
      )
      .toBe('failed');

    const [row] = await db`select error from scheduled_messages where id = ${created.id}`;
    expect(row?.error).toContain('Join the channel');

    // Nothing was posted…
    const [posted] =
      await db`select count(*)::int as n from messages where body = 'this will not go out'`;
    expect(posted?.n).toBe(0);

    // …the author was told, and the row says so and offers a way back.
    const [note] = await db`
      select title from notifications where type = 'reminder' and title like 'Your scheduled message%'
    `;
    expect(note?.title).toBe('Your scheduled message was not sent');

    await page.goto(`/w/${slug}/drafts`);
    await expect(page.getByText('this will not go out')).toBeVisible();
    await expect(page.getByText(/Join the channel/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reschedule to retry' })).toBeVisible();
  });

  test('Send later on the composer schedules the message and clears the box', async ({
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

    // Nothing to schedule until there is something to say.
    await expect(page.getByRole('button', { name: 'Send later' })).toBeDisabled();

    await box.fill('see you all Monday');
    await page.getByRole('button', { name: 'Send later' }).click();
    await page.getByRole('menuitem', { name: /In 1 hour/ }).click();

    await expect(
      page.getByRole('status').filter({ hasText: 'Message scheduled for' }),
    ).toBeVisible();
    await expect(box).toHaveValue('');

    const [row] = await db`
      select send_at > now() + interval '55 minutes' as later, status
        from scheduled_messages
       where body = 'see you all Monday' and workspace_id = ${workspace.id}
    `;
    expect(row).toMatchObject({ later: true, status: 'pending' });

    // And it is on the list, with a way to change its mind.
    await page.getByRole('link', { name: 'Drafts & scheduled' }).click();
    await expect(page.getByText('see you all Monday')).toBeVisible();
    await page.getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByText('see you all Monday')).toHaveCount(0);
  });
});

test.describe('reminders', () => {
  test('a reminder arrives in the inbox when it comes due, once', async ({
    page,
    app,
    db,
    signedIn,
    slug,
  }) => {
    test.setTimeout(90 * SECOND);
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    const message = await app.sendMessage(workspace.id, channel.id, 'chase the invoice on Friday');

    await app.call('saved.add', {
      workspaceId: workspace.id,
      messageId: message.id,
      remindAt: new Date(Date.now() + 5 * SECOND).toISOString(),
    });

    await expect
      .poll(
        async () => {
          const [row] = await db`
            select count(*)::int as n from notifications
             where type = 'reminder' and entity_id = ${message.id}
          `;
          return row?.n;
        },
        { timeout: 45 * SECOND },
      )
      .toBe(1);

    // Delivered once: a further pass does not deliver it again.
    await page.waitForTimeout(12 * SECOND);
    const [again] = await db`
      select count(*)::int as n from notifications where type = 'reminder' and entity_id = ${message.id}
    `;
    expect(again?.n).toBe(1);

    await page.goto(`/w/${slug}/inbox?tab=reminders`);
    await expect(page.getByText(/Reminder: chase the invoice on Friday/)).toBeVisible();
    // It links to the message, which the channel scrolls to.
    await page.getByText(/Reminder: chase the invoice on Friday/).click();
    await expect(page).toHaveURL(new RegExp(`/c/${channel.id}\\?m=${message.id}`));
  });
});
