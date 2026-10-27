import { expect, test } from '../fixtures';

/**
 * The Threads view: every conversation you are part of, across channels.
 */
test.describe('threads', () => {
  test('lists a thread you replied to, and opening it opens the thread beside the channel', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const engineering = await app.createChannel(workspace.id, 'Engineering');
    const design = await app.createChannel(workspace.id, 'Design');

    const root = await app.sendMessage(
      workspace.id,
      engineering.id,
      'who owns the release checklist?',
    );
    await app.call('message.send', {
      workspaceId: workspace.id,
      replyToMessageId: root.id,
      body: 'I can take it',
    });
    // A message with no replies is not a thread, and does not appear.
    await app.sendMessage(workspace.id, design.id, 'nobody has answered this');

    await page.goto(`/w/${slug}/threads`);
    await expect(page.getByRole('heading', { name: 'Threads' })).toBeVisible();

    const row = page.getByRole('link', { name: /who owns the release checklist/ });
    await expect(row).toBeVisible();
    await expect(row).toContainText('in #Engineering');
    await expect(row).toContainText('1 reply');
    await expect(page.getByText('nobody has answered this')).toHaveCount(0);

    await row.click();
    await expect(page).toHaveURL(new RegExp(`/c/${engineering.id}\\?thread=${root.id}`));
    // The reply is on screen without asking for it: the thread opened with the page.
    await expect(page.getByText('I can take it')).toBeVisible();
  });

  test('says so when there are none, and the sidebar link goes there', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    await app.createFirstWorkspace(slug);

    await page.goto(`/w/${slug}`);
    await page.getByRole('link', { name: 'Threads', exact: true }).first().click();
    await expect(page).toHaveURL(new RegExp(`/w/${slug}/threads`));
    await expect(page.getByText('No threads yet')).toBeVisible();
  });
});
