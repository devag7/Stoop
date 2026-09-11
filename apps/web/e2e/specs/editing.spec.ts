import { clickUntil, expect, fillWhenReady, test } from '../fixtures';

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
    await page.getByRole('button', { name: '+ Add a link' }).click();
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

  test('a saved view can be renamed and shared', async ({ page, app, signedIn, slug }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const project = await app.createProject(workspace.id, 'Launch');

    await page.goto(`/w/${slug}/p/${project.id}`);
    // A view saves a narrowed board; with nothing narrowed there is nothing to save.
    await fillWhenReady(page.getByPlaceholder('Filter'), 'launch');
    await page.getByRole('button', { name: 'Views', exact: true }).click();
    await page.getByRole('button', { name: 'Save this filter as a view' }).click();
    await fillWhenReady(page.getByLabel('Name for this view'), 'Launch work');
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    await page.getByRole('button', { name: 'Rename the Launch work view' }).click();
    await fillWhenReady(page.getByLabel('New name for the Launch work view'), 'Launch week');
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    const share = page.getByRole('button', { name: 'Share the Launch week view' });
    await expect(share).toBeVisible();
    await share.click();
    await expect(
      page.getByRole('button', { name: 'Stop sharing the Launch week view' }),
    ).toBeVisible();

    await page.reload();
    // After a reload the menu button is on the page before React has hydrated
    // it, and a click in that window opens nothing. Click until it says open.
    const views = page.getByRole('button', { name: 'Views', exact: true });
    await clickUntil(views, () =>
      expect(views).toHaveAttribute('aria-expanded', 'true', { timeout: 2_000 }),
    );
    await expect(
      page.getByRole('button', { name: 'Stop sharing the Launch week view' }),
    ).toBeAttached();
  });
});
