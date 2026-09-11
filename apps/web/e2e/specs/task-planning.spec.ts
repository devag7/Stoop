import { expect, test } from '../fixtures';

/**
 * Planning a task from its own page.
 *
 * Project settings told people "a task joins a cycle from its own page" while
 * the task page had no way to do it — the only route into a sprint was the API.
 * These pin the path a person actually takes, and that the history says so.
 */

test.describe('planning a task', () => {
  test('a task joins a cycle and a module, and its history says which', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const project = await app.createProject(workspace.id, 'Payments');
    const item = (await app.createWorkItem(
      workspace.id,
      project.id,
      'Wire up invoices',
      project.states[0]?.id ?? '',
    )) as { id: string };
    const cycle = await app.call<{ id: string }>('cycle.create', {
      workspaceId: workspace.id,
      projectId: project.id,
      name: 'Sprint 1',
    });
    await app.call('module.create', {
      workspaceId: workspace.id,
      projectId: project.id,
      name: 'Billing',
    });

    await page.goto(`/w/${slug}/i/${item.id}`);

    const cycleSelect = page.getByLabel('Cycle', { exact: true });
    // The options arrive with the cycle list; selecting before they exist
    // would choose nothing and fail somewhere confusing.
    await expect(cycleSelect.locator('option', { hasText: 'Sprint 1' })).toBeAttached();
    await cycleSelect.selectOption({ label: 'Sprint 1' });
    await expect(page.getByText('set cycle to Sprint 1')).toBeVisible();

    const billing = page.getByRole('button', { name: 'Billing', exact: true });
    await billing.click();
    await expect(billing).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('added it to Billing')).toBeVisible();

    await page.reload();
    await expect(page.getByLabel('Cycle', { exact: true })).toHaveValue(cycle.id);
    await expect(page.getByRole('button', { name: 'Billing', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  test('deleting a cycle from project settings keeps its tasks', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const project = await app.createProject(workspace.id, 'Payments');
    const item = (await app.createWorkItem(
      workspace.id,
      project.id,
      'Wire up invoices',
      project.states[0]?.id ?? '',
    )) as { id: string };
    const cycle = await app.call<{ id: string }>('cycle.create', {
      workspaceId: workspace.id,
      projectId: project.id,
      name: 'Sprint 1',
    });
    await app.call('cycle.addWorkItems', {
      workspaceId: workspace.id,
      id: cycle.id,
      workItemIds: [item.id],
    });

    await page.goto(`/w/${slug}/p/${project.id}/settings`);
    await page.getByRole('button', { name: 'Delete Sprint 1' }).click();
    await page.getByRole('button', { name: 'Delete — its tasks stay' }).click();
    await expect(page.getByRole('textbox', { name: 'Name of Sprint 1' })).toHaveCount(0);

    // The task is still there, and simply no longer in a cycle.
    await page.goto(`/w/${slug}/i/${item.id}`);
    await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Wire up invoices');
    await expect(page.getByLabel('Cycle', { exact: true })).toHaveValue('');
  });
});
