import { expect, stateNamed, test } from '../fixtures';

/**
 * Board, list and table are three readings of one query.
 *
 * The item query lives in `ProjectView` and is shared between them, so a layout
 * that shows a different set of items is showing a stale or separately-filtered
 * cache. That is the failure this guards against: not "does the table render",
 * but "do all three agree about what exists".
 */
test.describe('layouts', () => {
  const TITLES = ['Replace the boiler', 'Bleed the radiators', 'Lag the pipes'];

  test('board, list and table all show the same work items', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();

    const workspace = await app.createFirstWorkspace(slug);
    const project = await app.createProject(workspace.id, 'Design System');

    // One item per state group, so no layout can pass by accidentally showing
    // only the default column.
    const states = ['Backlog', 'Todo', 'In Progress'].map((name) => stateNamed(project, name));

    for (const [index, title] of TITLES.entries()) {
      const state = states[index];
      if (!state) throw new Error('missing state for fixture item');
      await app.createWorkItem(workspace.id, project.id, title, state.id);
    }

    await page.goto(`/w/${slug}/p/${project.id}`);

    for (const layout of ['Board', 'List', 'Table'] as const) {
      await page.getByRole('button', { name: layout }).click();
      await expect(page.getByRole('button', { name: layout })).toHaveAttribute(
        'aria-pressed',
        'true',
      );

      for (const title of TITLES) {
        await expect(
          page.getByText(title, { exact: true }),
          `"${title}" should be visible in the ${layout.toLowerCase()} layout`,
        ).toBeVisible();
      }
    }
  });

  test('the chosen layout survives a reload', async ({ page, app, signedIn, slug }) => {
    expect(signedIn.email).toBeTruthy();

    const workspace = await app.createFirstWorkspace(slug);
    const project = await app.createProject(workspace.id, 'Design System');

    await page.goto(`/w/${slug}/p/${project.id}`);
    await page.getByRole('button', { name: 'Table' }).click();
    await expect(page.getByRole('button', { name: 'Table' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // Stored in localStorage and applied in an effect, so the assertion also
    // covers the deliberate first-render-is-always-board hydration behaviour.
    await page.reload();
    await expect(page.getByRole('button', { name: 'Table' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });
});
