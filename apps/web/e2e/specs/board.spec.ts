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

    // The announcements dnd-kit emits for this sequence are written out in
    // BoardLayout, and the live region is the only place the drag says what it
    // currently thinks it is over. Dropping is only meaningful once it says
    // "In Progress", so that is what gates the second Space.
    //
    // The arrow key is pressed until it arrives rather than once, because one
    // press does not reliably cross a column: `over` is recomputed in a later
    // commit than the key handler, and the distance a single press covers
    // depends on where the card sits inside its column. Pressing once and
    // dropping immediately is what made this fail about one run in sixteen —
    // the drop landed while `over` was still the card itself, dnd-kit
    // announced "was dropped on Wire up the boiler", and nothing moved.
    //
    // "Picked up" is deliberately not asserted: `onDragOver` fires straight
    // after `onDragStart` and the region is `aria-atomic`, so that text is
    // replaced before any assertion could read it.
    const announcer = page.locator('[role="status"][aria-live]');

    await page.getByRole('button', { name: 'Reorder Wire up the boiler' }).focus();
    await page.keyboard.press('Space');

    await expect(async () => {
      await page.keyboard.press('ArrowRight');
      await expect(announcer).toContainText('is over In Progress', { timeout: 1000 });
    }).toPass({ timeout: 15_000 });

    await page.keyboard.press('Space');
    await expect(announcer).toContainText('was dropped on In Progress');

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

    // Escape has to cancel something. Pressing ArrowRight once and escaping
    // immediately usually cancels a drag that had not moved yet, so the
    // assertions below would hold even if cancelling were broken. Waiting for
    // the card to actually be over another column first is what gives this
    // test something to prove.
    const announcer = page.locator('[role="status"][aria-live]');

    await page.getByRole('button', { name: 'Reorder Do not move me' }).focus();
    await page.keyboard.press('Space');

    await expect(async () => {
      await page.keyboard.press('ArrowRight');
      await expect(announcer).toContainText('is over In Progress', { timeout: 1000 });
    }).toPass({ timeout: 15_000 });

    await page.keyboard.press('Escape');
    await expect(announcer).toContainText('was cancelled');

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
