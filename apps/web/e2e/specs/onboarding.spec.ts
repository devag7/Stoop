import { expect, test } from '../fixtures';

/**
 * First-run onboarding.
 *
 * A signed-in account that belongs to no workspace can reach nothing: every
 * other workspace procedure requires a membership, so the only way out of that
 * closed loop is `onboarding.createFirstWorkspace`. If this screen breaks, a
 * fresh install is a dead end — and there is nothing else reachable that would
 * notice.
 */
test.describe('first-run onboarding', () => {
  test('an account with no workspace creates one and arrives inside it', async ({
    page,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();

    await page.goto('/w');
    await expect(page.getByRole('heading', { name: 'Create your workspace' })).toBeVisible();

    await page.getByLabel('Workspace name').fill('Acme');
    // The address is derived from the name until it is touched. Typing one is
    // both the realistic path and what keeps repeated runs from colliding on
    // the unique index over `workspaces.slug`.
    await page.getByLabel('Address').fill(slug);
    await page.getByRole('button', { name: 'Create workspace' }).click();

    await expect(page).toHaveURL(`/w/${slug}`);
    await expect(page.getByRole('heading', { name: 'Acme' })).toBeVisible();
    // Brand new: no projects, and the screen offers the next step rather than
    // just reporting emptiness.
    //
    // Scoped to `main`, because the shell's sidebar lists projects too and says
    // so when there are none. Both are correct; an unscoped match resolves to
    // two elements and fails on strict mode.
    const content = page.getByRole('main');
    await expect(content.getByText('No projects yet')).toBeVisible();
    await expect(content.getByRole('button', { name: 'Create your first project' })).toBeVisible();
  });

  test('a member with exactly one workspace is sent straight into it', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    await app.createFirstWorkspace(slug);

    // One workspace is not a choice, so /w must not stop to ask.
    await page.goto('/w');
    await expect(page).toHaveURL(`/w/${slug}`);
  });
});
