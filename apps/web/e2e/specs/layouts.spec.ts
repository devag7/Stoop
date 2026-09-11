import type { Page } from '@playwright/test';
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
      await chooseLayout(page, layout);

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
    await chooseLayout(page, 'Table');

    // Stored in localStorage and applied in an effect, so the assertion also
    // covers the deliberate first-render-is-always-board hydration behaviour.
    await page.reload();
    await expect(page.getByRole('button', { name: 'Table' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });
});

/**
 * Pick a layout, and keep picking it until it has actually been picked.
 *
 * `goto` resolves on the load event, and in `next dev` React can still be
 * hydrating after that. A click in that window lands on a switcher button that
 * is visible, enabled and inert: nothing is chosen, nothing is stored, and the
 * `aria-pressed` assertion waits its whole budget for a change that will never
 * come. That is how "the chosen layout survives a reload" flaked on CI twice —
 * at the assertion straight after the click, before the reload it is named for
 * had even happened.
 *
 * Retrying the click is safe because choosing the layout already chosen is a
 * no-op, and it cannot mask a real failure: if the switcher is genuinely
 * broken, no number of clicks sets `aria-pressed` and this still times out.
 */
async function chooseLayout(page: Page, name: 'Board' | 'List' | 'Table'): Promise<void> {
  const button = page.getByRole('button', { name });
  await expect(async () => {
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true', { timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
}
