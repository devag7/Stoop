import type { Page } from '@playwright/test';
import { type App, type Project, column, expect, stateNamed, test } from '../fixtures';

/**
 * The board, and the one interaction on it that can lose someone's work.
 *
 * Moving a card is an optimistic mutation: the cache is rewritten before the
 * server answers, and rolled back only if it refuses. The card therefore looks
 * moved either way, which makes the assertion *after a reload* the only one
 * worth making — a move that was not persisted is a move that did not happen.
 *
 * The drag is done with the keyboard rather than by synthesising pointer
 * events. dnd-kit supports it natively (space to pick up, arrows to move, space
 * to drop), it is dramatically less flaky than driving a collision detector
 * with fake mouse moves, and it proves the accessibility path works at the same
 * time — which the mouse version would not.
 */
test.describe('board', () => {
  test('a card moved to another column stays there after a reload', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const { project, todo, inProgress } = await boardWithOneItem(
      page,
      app,
      slug,
      'Wire up the boiler',
    );

    await page.goto(`/w/${slug}/p/${project.id}`);
    await expect(column(page, todo)).toContainText('Wire up the boiler');

    // The announcements dnd-kit emits for exactly this sequence are written out
    // in BoardLayout: "picked up", "is over In Progress", "was dropped on".
    await page.getByRole('button', { name: 'Reorder Wire up the boiler' }).focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Space');

    await expect(column(page, inProgress)).toContainText('Wire up the boiler');

    // Optimistic until proven otherwise. Only a reload can tell an accepted
    // move from one the server rejected and the client quietly rolled back.
    await page.reload();
    await expect(column(page, inProgress)).toContainText('Wire up the boiler');
    await expect(column(page, todo)).not.toContainText('Wire up the boiler');
  });

  test('cancelling a drag with escape leaves the card where it was', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const { project, todo, inProgress } = await boardWithOneItem(page, app, slug, 'Do not move me');

    await page.goto(`/w/${slug}/p/${project.id}`);

    await page.getByRole('button', { name: 'Reorder Do not move me' }).focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Escape');

    await page.reload();
    await expect(column(page, todo)).toContainText('Do not move me');
    await expect(column(page, inProgress)).not.toContainText('Do not move me');
  });
});

async function boardWithOneItem(
  _page: Page,
  app: App,
  slug: string,
  title: string,
): Promise<{ project: Project; todo: string; inProgress: string }> {
  const workspace = await app.createFirstWorkspace(slug);
  const project = await app.createProject(workspace.id, 'Design System');

  const todo = stateNamed(project, 'Todo');
  const inProgress = stateNamed(project, 'In Progress');

  await app.createWorkItem(workspace.id, project.id, title, todo.id);

  return { project, todo: todo.name, inProgress: inProgress.name };
}
