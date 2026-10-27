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
    // Brand new, and already somewhere to speak: the workspace starts with
    // #general, it is in the sidebar, and it opens. A first workspace with no
    // channel was a blank screen with nowhere to start.
    const general = page.getByRole('link', { name: 'general', exact: true });
    await expect(general).toBeVisible();
    await general.click();
    await expect(page).toHaveURL(new RegExp(`/w/${slug}/c/`));
    await expect(page.getByRole('heading', { name: 'general' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: /Message general/ })).toBeEnabled();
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
