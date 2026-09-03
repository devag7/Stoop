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

  test('a channel appears in the sidebar and opens from it', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    await app.createChannel(workspace.id, 'Engineering');

    await page.goto(`/w/${slug}`);
    const sidebar = page.getByRole('complementary');
    await sidebar.getByRole('link', { name: 'Engineering' }).click();

    await expect(page).toHaveURL(/\/c\//);
    await expect(page.getByRole('heading', { name: 'Engineering' })).toBeVisible();
  });
});
