import { clickUntil, expect, test } from '../fixtures';

/**
 * Search and the palette.
 *
 * The point of asking five tables at once is that the answer ranks across all
 * of them, so the assertions here are that a message and a work item both come
 * back from one query, and that a private conversation does not.
 */
test.describe('search', () => {
  test('one query reaches tasks and messages together', async ({ page, app, signedIn, slug }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const project = await app.createProject(workspace.id, 'Design System');
    const state = project.states[0];
    await app.createWorkItem(workspace.id, project.id, 'Rewrite the importer', state?.id ?? '');

    const channel = await app.createChannel(workspace.id, 'Engineering');
    await app.sendMessage(workspace.id, channel.id, 'the importer keeps dropping custom fields');

    await page.goto(`/w/${slug}`);
    const dialog = page.getByRole('dialog', { name: 'Search' });
    // The button is server-rendered; a click before hydration opens nothing.
    await clickUntil(page.getByRole('button', { name: /Search/ }), () =>
      expect(dialog).toBeVisible({ timeout: 2_000 }),
    );

    await expect(dialog).toBeVisible();
    await dialog.getByRole('textbox', { name: 'Search' }).fill('importer');

    // A work item and a chat message, from one query, ranked together. A
    // product whose chat is a separate service cannot answer this at all.
    await expect(dialog.getByText('Rewrite the importer')).toBeVisible({ timeout: 10_000 });
    await expect(dialog.getByText(/keeps dropping custom fields/)).toBeVisible();
  });

  test('does not return messages from a channel the caller is not in', async ({
    page,
    app,
    db,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);

    // A private channel the caller is genuinely not a member of, with a message
    // in it. Search is the most effective way to read a private conversation
    // ever added to a codebase if its message arm forgets the predicate.
    const [hidden] = await db`
      insert into channels (workspace_id, type, name, slug)
      values (${workspace.id}, 'private', 'Founders', 'founders')
      returning id
    `;
    const [thread] = await db`
      insert into threads (workspace_id, owner_type, owner_channel_id)
      values (${workspace.id}, 'channel', ${hidden?.id})
      returning id
    `;
    await db`
      insert into messages (workspace_id, thread_id, channel_id, body)
      values (${workspace.id}, ${thread?.id}, ${hidden?.id}, 'salaries are decided on friday')
    `;

    await page.goto(`/w/${slug}`);
    const dialog = page.getByRole('dialog', { name: 'Search' });
    // The button is server-rendered; a click before hydration opens nothing.
    await clickUntil(page.getByRole('button', { name: /Search/ }), () =>
      expect(dialog).toBeVisible({ timeout: 2_000 }),
    );
    await dialog.getByRole('textbox', { name: 'Search' }).fill('salaries');

    await expect(dialog.getByText(/Nothing matches/)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('salaries are decided on friday')).toHaveCount(0);
  });

  test('opens the palette with the keyboard and navigates from it', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    await app.createProject(workspace.id, 'Design System');

    await page.goto(`/w/${slug}`);

    // Wait for the shell to be live before pressing anything.
    //
    // The shortcut is registered by an effect, so a keypress that lands before
    // hydration goes nowhere at all — no dialog, no error, and a timeout that
    // says "element(s) not found" about the dialog rather than anything about
    // the cause. This spec had been flaky since Phase 3 and was diagnosed as a
    // focus race; it is the same hydration window that was making the settings
    // forms flaky, and the same fix.
    //
    // The project name in the sidebar is fetched by the client, so seeing it is
    // proof that React is running and its effects have gone — which is exactly
    // the condition the keypress needs and nothing weaker.
    // `.first()` because the project appears in the sidebar and on the page;
    // either one being there proves the same thing.
    await expect(page.getByRole('link', { name: 'Design System' }).first()).toBeVisible();

    await page.keyboard.press('ControlOrMeta+k');

    const dialog = page.getByRole('dialog', { name: 'Search' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('textbox', { name: 'Search' }).fill('Design');
    await expect(dialog.getByText('Design System')).toBeVisible({ timeout: 10_000 });

    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/p\//);
  });
  test('search by meaning says what it needs rather than failing', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    await app.createProject(workspace.id, 'Design System');

    await page.goto(`/w/${slug}`);
    // Same hydration gate as above: the sidebar's project link is fetched by
    // the client, so seeing it means the shortcut handler is attached.
    await expect(page.getByRole('link', { name: 'Design System' }).first()).toBeVisible();
    await page.keyboard.press('ControlOrMeta+k');

    const dialog = page.getByRole('dialog', { name: 'Search' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('textbox', { name: 'Search' }).fill('billing is broken');
    await page.keyboard.press('Shift+Enter');

    // A new workspace has no key that can make embeddings. Whether this server
    // has an AI gateway at all decides which of the two it says; either way it
    // says so, instead of an empty list or an error.
    await expect(
      dialog.getByText(
        /Search by meaning (needs a key that can make embeddings|is not set up on this server)/,
      ),
    ).toBeVisible({ timeout: 10_000 });

    // And indexing refuses for the same reason, before sending anything.
    await page.goto(`/w/${slug}/settings/ai`);
    const index = page.getByRole('button', { name: 'Index for search' });
    await expect(index).toBeEnabled();
    await index.click();
    await expect(page.getByText(/No key in this workspace can make embeddings/)).toBeVisible();
  });
});
