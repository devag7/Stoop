import { expect, test } from '../fixtures';

/**
 * The claim the product is built on.
 *
 * Phase 3's exit criterion, stated as a test: a conversation in a channel
 * produces tasks without leaving the channel, and each task carries the
 * discussion it came out of.
 *
 * The assertion that matters is the last one. Anything can create a work item
 * from a string; the thing competitors cannot copy quickly is that the item and
 * the message are one graph afterwards, so the discussion is still live on both
 * sides rather than snapshotted into a description field.
 */
test.describe('chat and tasks are one graph', () => {
  test('a conversation produces tasks without leaving the channel', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    await app.createProject(workspace.id, 'Design System');
    const channel = await app.createChannel(workspace.id, 'Engineering');

    for (const body of [
      'The importer drops custom fields on ClickUp imports',
      'Also the board flickers when a card moves',
      'And we still owe the docs a migration guide',
    ]) {
      await app.sendMessage(workspace.id, channel.id, body);
    }

    await page.goto(`/w/${slug}/c/${channel.id}`);
    await expect(page.getByText('The importer drops custom fields')).toBeVisible();

    // Three tasks, and the URL never changes: the whole point is that the
    // decision is made where the discussion is.
    const urlBefore = page.url();

    const lines = [
      'The importer drops custom fields on ClickUp imports',
      'Also the board flickers when a card moves',
      'And we still owe the docs a migration guide',
    ];

    for (const [index, line] of lines.entries()) {
      // The message row, rather than the text's parent element: a body is
      // rendered through the formatter now, so the text sits deeper than it
      // used to, while the hover actions stay on the row.
      const row = page.locator('[class*="group/message"]').filter({ hasText: line });
      await row.hover();
      await row.getByRole('button', { name: 'More actions' }).click();
      await page.getByRole('menuitem', { name: 'Turn into task' }).click();
      await page.getByRole('button', { name: /Design System/ }).click();
      // Waiting on the count rather than on "one is visible": the second
      // iteration would otherwise pass instantly against the first chip and
      // race the bar that is still closing.
      await expect(page.getByText('Created')).toHaveCount(index + 1, { timeout: 10_000 });
    }

    expect(page.url()).toBe(urlBefore);

    // Three chips, one per message, each naming a real item.
    await expect(page.getByText('Created')).toHaveCount(3);
  });

  test('a task carries the discussion it came out of', async ({ page, app, signedIn, slug }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    await app.createProject(workspace.id, 'Design System');
    const channel = await app.createChannel(workspace.id, 'Engineering');
    await app.sendMessage(workspace.id, channel.id, 'The importer drops custom fields');

    await page.goto(`/w/${slug}/c/${channel.id}`);
    const row = page
      .locator('[class*="group/message"]')
      .filter({ hasText: 'The importer drops custom fields' });
    await row.hover();
    await row.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Turn into task' }).click();
    await page.getByRole('button', { name: /Design System/ }).click();

    // Follow the chip to the item.
    const chip = page.getByRole('link', { name: /DS-1/ });
    await expect(chip).toBeVisible({ timeout: 10_000 });
    await chip.click();

    await expect(page).toHaveURL(/\/i\//);
    // Not a copy of the text in a description field — a link back to the
    // message, under a heading that says where it came from.
    //
    // Scoped to that section on purpose: the phrase is also the item's title,
    // because the title was taken from the message. Matching both would pass
    // even if the link were missing entirely.
    const origin = page.locator('section').filter({ hasText: 'Came out of' });
    await expect(origin).toBeVisible();
    await expect(origin.getByText('The importer drops custom fields')).toBeVisible();
    // And it is a link into the channel, not a snapshot of the words.
    await expect(origin.getByRole('link')).toHaveAttribute('href', /\/c\//);
  });

  test('a work item comment is a message in the same table', async ({
    page,
    app,
    db,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const project = await app.createProject(workspace.id, 'Design System');
    const state = project.states[0];
    const item = await app.createWorkItem(
      workspace.id,
      project.id,
      'Rewrite the importer',
      state?.id ?? '',
    );

    await page.goto(`/w/${slug}/i/${item.id}`);
    await expect(page.getByRole('heading', { name: 'Rewrite the importer' })).toBeVisible();

    await page.getByRole('textbox', { name: /Message DS-1/ }).fill('picking this up now');
    await page.keyboard.press('Enter');
    await expect(page.getByText('picking this up now')).toBeVisible();

    // The proof that this is not a second comment system: the row is in
    // `messages`, in a thread owned by the work item.
    // Scoped to this test's own item. Specs run in parallel against one
    // database, so matching on the body alone picks up another worker's row and
    // fails on a count rather than on the thing under test.
    const rows = await db`
      select t.owner_type, t.owner_work_item_id
      from messages m
      join threads t on t.id = m.thread_id
      where m.body = 'picking this up now'
        and t.owner_work_item_id = ${item.id}
    `;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.owner_type).toBe('work_item');
    expect(rows[0]?.owner_work_item_id).toBe(item.id);
  });

  test('mentioning a task in chat gives it a live chip and a backlink', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const project = await app.createProject(workspace.id, 'Design System');
    const state = project.states[0];
    const item = await app.createWorkItem(
      workspace.id,
      project.id,
      'Rewrite the importer',
      state?.id ?? '',
    );
    const channel = await app.createChannel(workspace.id, 'Engineering');

    await page.goto(`/w/${slug}/c/${channel.id}`);
    const composer = page.getByRole('textbox', { name: /Message Engineering/ });
    await composer.fill('blocked on @Rewrite');

    // The picker offers the task by any word in it, not only by its identifier.
    await expect(page.getByRole('button', { name: /Rewrite the importer/ })).toBeVisible({
      timeout: 10_000,
    });
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');

    // The chip carries the item's state, read live rather than stored on the
    // link — which is the entire reason to render one.
    const chip = page.getByRole('link', { name: /Rewrite the importer/ });
    await expect(chip).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Mentioned').first()).toBeVisible();

    // And the item shows the conversation from its own side.
    await chip.click();
    await expect(page).toHaveURL(new RegExp(`/i/${item.id}`));
    const mentioned = page.locator('section').filter({ hasText: 'Mentioned in' });
    await expect(mentioned.getByText('blocked on')).toBeVisible();
  });
});
