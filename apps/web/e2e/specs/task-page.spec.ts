import { expect, test } from '../fixtures';

/**
 * The parts of a task page that hang off it: files, documents, and — from
 * project settings — the project the task lives in.
 *
 * Each of these had an API and no page. These tests drive the page, and check
 * the database for the half a person cannot see.
 */

test.describe('a task page', () => {
  test('a file attaches to the task, straight to storage', async ({
    page,
    app,
    db,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const project = await app.createProject(workspace.id, 'Payments');
    const item = (await app.createWorkItem(
      workspace.id,
      project.id,
      'Reconcile payouts',
      project.states[0]?.id ?? '',
    )) as { id: string };

    await page.goto(`/w/${slug}/i/${item.id}`);
    await expect(page.getByText('Nothing attached.')).toBeVisible();

    await page.setInputFiles('input[aria-label="Files to attach"]', {
      name: 'payouts.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('a stack trace'),
    });

    // A file card, not a bare link: the name opens the viewer, which is what
    // the same component does for a file posted in a channel. Anchored, because
    // the card's own action menu is called "Actions for payouts.txt" and an
    // unanchored pattern matches both.
    await expect(page.getByRole('button', { name: /^payouts\.txt/ })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText('13 B')).toBeVisible();

    const rows = await db`
      select entity_type, entity_id, file_name
      from attachments
      where workspace_id = ${workspace.id}
    `;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.entity_type).toBe('work_item');
    expect(rows[0]?.entity_id).toBe(item.id);
    expect(rows[0]?.file_name).toBe('payouts.txt');
  });

  test('a document links to the task by title, and unlinks', async ({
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
      'Reconcile payouts',
      project.states[0]?.id ?? '',
    )) as { id: string };
    // Documents are not created in the web app; they arrive through the API.
    await app.createDocument(workspace.id, 'Payouts runbook');

    await page.goto(`/w/${slug}/i/${item.id}`);
    await expect(page.getByText('No documents linked.')).toBeVisible();

    await page.getByRole('button', { name: 'Link a document' }).click();
    const picker = page.getByLabel('Document to link');
    await expect(picker.locator('option', { hasText: 'Payouts runbook' })).toBeAttached();
    await picker.selectOption({ label: 'Payouts runbook' });

    await expect(page.getByRole('link', { name: /Payouts runbook/ })).toBeVisible();

    await page.getByRole('button', { name: 'Unlink Payouts runbook' }).click();
    await expect(page.getByText('No documents linked.')).toBeVisible();
    await expect(page.getByRole('link', { name: /Payouts runbook/ })).toHaveCount(0);
  });

  test('a project is deleted only after its name is typed', async ({
    page,
    app,
    db,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const project = await app.createProject(workspace.id, 'Scratch');

    await page.goto(`/w/${slug}/p/${project.id}/settings`);
    await page.getByRole('button', { name: 'Delete project…' }).click();

    const confirm = page.getByRole('button', { name: 'Delete project', exact: true });
    // The wrong name leaves the button shut.
    await page.getByLabel('Project name, to confirm deleting it').fill('Scratc');
    await expect(confirm).toBeDisabled();

    await page.getByLabel('Project name, to confirm deleting it').fill('Scratch');
    await expect(confirm).toBeEnabled();
    await confirm.click();

    await expect(page).toHaveURL(new RegExp(`/w/${slug}$`));

    const rows = await db`select deleted_at from projects where id = ${project.id}`;
    expect(rows.length === 0 || rows[0]?.deleted_at !== null).toBe(true);
  });

  test('custom fields keep the order they are arranged in', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const project = await app.createProject(workspace.id, 'Payments');
    for (const [key, name] of [
      ['severity', 'Severity'],
      ['customer', 'Customer'],
    ]) {
      await app.call('customField.create', {
        workspaceId: workspace.id,
        projectId: project.id,
        key,
        name,
        kind: 'text',
      });
    }

    await page.goto(`/w/${slug}/p/${project.id}/settings`);
    const fields = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: 'Fields', exact: true }) });
    const names = fields.getByRole('textbox', { name: /^Name of / });

    await expect(names).toHaveCount(2);
    await expect(names.nth(0)).toHaveValue('Severity');

    await fields.getByRole('button', { name: 'Move Customer up' }).click();
    await expect(names.nth(0)).toHaveValue('Customer');

    await page.reload();
    await expect(names.nth(0)).toHaveValue('Customer');
    await expect(names.nth(1)).toHaveValue('Severity');
  });
});
