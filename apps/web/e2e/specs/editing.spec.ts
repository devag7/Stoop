import { expect, fillWhenReady, test } from '../fixtures';

/**
 * Changing a thing after making it.
 *
 * Teams, bookmarks and saved views could be created and deleted and not
 * edited, so a typo or a moved link cost a delete and a re-create — and for a
 * team, every assignment and @-mention pointing at the old one. Each test makes
 * the thing through the interface, changes it through the interface, and
 * reloads to prove the change was written rather than held on the page.
 */

test.describe('editing after creating', () => {
  test('a team can be renamed in place', async ({ page, app, signedIn, slug }) => {
    expect(signedIn.email).toBeTruthy();
    await app.createFirstWorkspace(slug);

    await page.goto(`/w/${slug}/settings/teams`);
    await page.getByRole('button', { name: 'New team' }).click();
    await fillWhenReady(page.getByLabel('Team name'), 'Platform');
    await page.getByRole('button', { name: 'Create', exact: true }).click();

    // A new team opens itself, so the rename field is already on screen.
    const rename = page.getByLabel('Rename Platform');
    await expect(rename).toBeVisible();
    await rename.fill('Infrastructure');
    await rename.press('Enter');

    await expect(page.getByLabel('Rename Infrastructure')).toBeVisible();

    await page.reload();
    await expect(page.getByText('Infrastructure', { exact: true })).toBeVisible();
    await expect(page.getByText('Platform', { exact: true })).toHaveCount(0);
  });

  test('a channel bookmark can be edited without losing its place', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');

    await page.goto(`/w/${slug}/c/${channel.id}`);
    await page.getByRole('button', { name: 'Add a link' }).click();
    await fillWhenReady(page.getByLabel('What it is called'), 'Runbook');
    await fillWhenReady(page.getByLabel('Where it points'), 'https://example.com/runbook');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Runbook' })).toBeVisible();

    await page.getByRole('button', { name: 'Edit the Runbook bookmark' }).click();
    await fillWhenReady(page.getByLabel('What it is called'), 'On-call runbook');
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    const edited = page.getByRole('link', { name: 'On-call runbook' });
    await expect(edited).toBeVisible();

    await page.reload();
    await expect(page.getByRole('link', { name: 'On-call runbook' })).toHaveAttribute(
      'href',
      'https://example.com/runbook',
    );
  });

  // Real key presses, not `fill`: the title field re-took focus on every
  // render, so after one character typed into the address the rest of it
  // landed in the title (found Dec 3).
  test('typing a bookmark address keeps the caret in the address', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');

    await page.goto(`/w/${slug}/c/${channel.id}`);
    await page.getByRole('button', { name: 'Add a link' }).click();
    const title = page.getByLabel('What it is called');
    await expect(title).toBeFocused();
    await title.pressSequentially('Runbook');

    const address = page.getByLabel('Where it points');
    await address.click();
    await address.pressSequentially('https://example.com/runbook');

    await expect(address).toBeFocused();
    await expect(address).toHaveValue('https://example.com/runbook');
    await expect(title).toHaveValue('Runbook');
  });
});
