import { expect, test } from '../fixtures';

/**
 * Creating a project, through the form, ending on its board.
 *
 * The workflow assertion is the point. `project.create` seeds five states in
 * the same transaction as the project, because a project with no states cannot
 * hold a work item and the board has nothing to draw — shipping an empty
 * project is shipping a broken one. This is the test that notices if that
 * seeding is ever dropped, renamed or reordered.
 */
test.describe('projects', () => {
  test('creating a project lands on its board with the default workflow', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    await app.createFirstWorkspace(slug);

    await page.getByRole('button', { name: 'Create your first project' }).click();
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Design System');
    await page.getByRole('button', { name: 'Create project' }).click();

    await expect(page).toHaveURL(new RegExp(`/w/${slug}/p/[0-9a-f-]{36}$`));
    await expect(page.getByRole('heading', { name: /Design System/ })).toBeVisible();

    // Backlog → Todo → In Progress → Done → Cancelled, one per state group.
    // Each column is a labelled section, so this also asserts the board can be
    // navigated by landmark rather than only by sight.
    for (const state of ['Backlog', 'Todo', 'In Progress', 'Done', 'Cancelled']) {
      await expect(
        page.getByRole('region', { name: new RegExp(`^${state}, `) }),
        `the "${state}" column should be on the board`,
      ).toBeVisible();
    }
  });

  test('a created project appears in the workspace listing under its derived key', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    await app.createFirstWorkspace(slug);

    await page.getByRole('button', { name: 'Create your first project' }).click();
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Design System');
    await page.getByRole('button', { name: 'Create project' }).click();
    await expect(page).toHaveURL(new RegExp(`/w/${slug}/p/`));

    await page.goto(`/w/${slug}`);
    // Scoped to `main`: the shell's sidebar also links every project, so an
    // unscoped locator matches the nav entry as well as the listing.
    const content = page.getByRole('main');
    await expect(content.getByRole('link', { name: /Design System/ })).toBeVisible();
    // The key is derived server-side from the name: DS for "Design System".
    // It is baked into every identifier the project will ever issue.
    await expect(content.getByText('DS', { exact: true })).toBeVisible();
  });
});
