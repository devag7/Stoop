import type { Page } from '@playwright/test';
import { expect, fillWhenReady, test } from '../fixtures';

/**
 * What a task carries beyond its title: the fields a project added, the time
 * spent on it, and a history of what changed.
 *
 * Each of these had a working API and no way in from the interface — custom
 * fields could be set by the assistant and not by a person, time could only be
 * recorded by a running timer, and the history recorded one kind of change out
 * of seven. The tests drive the controls a person uses and check what the next
 * screen shows.
 */

test.describe('task details', () => {
  test('a field added in project settings can be answered on a task', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const project = await app.createProject(workspace.id, 'Fields');

    await page.goto(`/w/${slug}/p/${project.id}/settings`);
    await fillWhenReady(page.getByLabel('New field'), 'Severity');
    await page.getByLabel('Kind').selectOption('select');
    await fillWhenReady(page.getByLabel('Choices, one per line'), 'Low\nHigh');
    await page.getByRole('button', { name: 'Add field' }).click();
    await expect(page.getByRole('listitem').filter({ hasText: 'This project' })).toBeVisible();

    await openNewTask(page, slug, project.id, 'Triage the crash report');

    const severity = page.getByLabel('Severity');
    await expect(severity).toBeVisible();
    await severity.selectOption('high');

    // Written, not just held by the select: a reload reads it back from the API.
    await page.reload();
    await expect(page.getByLabel('Severity')).toHaveValue('high');
  });

  test('time logged by hand shows on the task and can be taken back', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const project = await app.createProject(workspace.id, 'Time');

    await openNewTask(page, slug, project.id, 'Pair on the importer');

    await page.getByRole('button', { name: 'Log time' }).click();
    await fillWhenReady(page.getByLabel('Minutes'), '45');
    await page.getByRole('button', { name: 'Add entry' }).click();

    const remove = page.getByRole('button', { name: 'Remove the 45m entry' });
    await expect(remove).toBeVisible();

    await remove.click();
    await expect(page.getByText('Nothing logged')).toBeVisible();
  });

  test('a change to a task appears in its history without a reload', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const project = await app.createProject(workspace.id, 'History');

    await openNewTask(page, slug, project.id, 'Rotate the signing key');

    // Exact: the priority icons are labelled "No priority", "High" and so on,
    // and a substring match finds them before it finds the control.
    await page.getByLabel('Priority', { exact: true }).selectOption('high');
    await expect(page.getByText('changed priority from none to high')).toBeVisible();
  });
});

/** Make a task from the first column and open it, the way a person would. */
async function openNewTask(page: Page, slug: string, projectId: string, name: string) {
  await page.goto(`/w/${slug}/p/${projectId}`);
  await page.getByRole('button', { name: 'New task' }).first().click();

  const title = `${name} ${Date.now().toString(36)}`;
  await fillWhenReady(page.getByLabel('Task title'), title);
  await page.getByRole('button', { name: 'Create task', exact: true }).click();

  const card = page.getByRole('link', { name: title });
  await expect(card).toBeVisible();
  await card.click();
  await expect(page).toHaveURL(/\/i\//);
}
