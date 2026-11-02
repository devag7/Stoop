import type { Browser, Page } from '@playwright/test';
import { signInContext } from '../auth';
import { WEB_ORIGIN } from '../env';
import { type Database, PASSWORD, expect, test } from '../fixtures';

/**
 * The second half of Phase 2's exit criterion: documents survive concurrent
 * editing without conflict.
 *
 * "Without conflict" is the specific claim, and it is stronger than "both
 * people can type". Two editors writing into the same paragraph at the same
 * moment must converge on one document that contains both contributions, in
 * some order, with nothing dropped and no error — regardless of which set of
 * operations reaches the server first. That is what a CRDT buys and what the
 * plumbing around it can quietly break: a stray local undo stack, a document
 * replaced rather than merged on load, an editor bound to the wrong field.
 */

const SYNC_BUDGET_MS = 5_000;

test.describe('documents', () => {
  test('two people editing one document converge on both their words', async ({
    page,
    app,
    signedIn,
    slug,
    db,
    browser,
  }) => {
    expect(signedIn.email).toBeTruthy();

    const workspace = await app.createFirstWorkspace(slug);
    const created = await app.createDocument(workspace.id, 'Architecture');

    const collaborator = await addCollaborator(app, db, workspace.id, 'doc');
    const second = await signInSecondBrowser(browser, collaborator);

    try {
      await page.goto(`/w/${slug}/d/${created.id}`);
      await second.goto(`/w/${slug}/d/${created.id}`);

      const first = page.getByRole('textbox', { name: 'Document body' });
      const other = second.getByRole('textbox', { name: 'Document body' });

      // Both editors have to be connected before either types. Typing into an
      // editor that has not synced yet is a valid thing for a person to do and
      // a bad thing for this test to do: it would pass on a document that had
      // merged nothing, because there was nothing to merge.
      await expect(page.getByText('Connecting to the document…')).toBeHidden({
        timeout: SYNC_BUDGET_MS,
      });
      await expect(second.getByText('Connecting to the document…')).toBeHidden({
        timeout: SYNC_BUDGET_MS,
      });

      await first.click();
      await first.pressSequentially('the gateway holds a capability');

      // What the other browser sees is the merge, not a copy: it arrived as Yjs
      // operations and was applied to a document this browser already had.
      await expect(other).toContainText('the gateway holds a capability', {
        timeout: SYNC_BUDGET_MS,
      });

      await other.click();
      await other.press('End');
      await other.pressSequentially(', not a scope');

      // Both contributions, in both browsers. Neither overwrote the other.
      //
      // Read without the collaboration carets. Another person's cursor renders
      // their name as a `<span>` inside the paragraph — positioned above the
      // line by CSS, but still part of the element's text — so `toContainText`
      // sees "a capabilitySomeone, not a scope" and the sentence appears to
      // have been corrupted by a feature working exactly as designed.
      for (const editor of [first, other]) {
        await expect
          .poll(() => documentText(editor), { timeout: SYNC_BUDGET_MS })
          .toContain('the gateway holds a capability, not a scope');
      }
    } finally {
      await second.context().close();
    }
  });

  test('what was typed is still there after a reload', async ({ page, app, signedIn, slug }) => {
    // The merge is in memory until Hocuspocus debounces a save through
    // `document.saveState`. A reload is the only thing that distinguishes a
    // document that persisted from one that was only ever in two browsers.
    expect(signedIn.email).toBeTruthy();

    const workspace = await app.createFirstWorkspace(slug);
    const created = await app.createDocument(workspace.id, 'Runbook');

    await page.goto(`/w/${slug}/d/${created.id}`);
    const editor = page.getByRole('textbox', { name: 'Document body' });
    await expect(page.getByText('Connecting to the document…')).toBeHidden({
      timeout: SYNC_BUDGET_MS,
    });

    await editor.click();
    await editor.pressSequentially('restart the workers in order');

    // Longer than the server's 2s debounce, so the save has actually happened
    // rather than being raced.
    await page.waitForTimeout(3_500);
    await page.reload();

    await expect(page.getByRole('textbox', { name: 'Document body' })).toContainText(
      'restart the workers in order',
      {
        timeout: SYNC_BUDGET_MS,
      },
    );
  });

  test('the title is saved separately from the body', async ({ page, app, signedIn, slug }) => {
    // The body is a CRDT and the title is a column. Putting the title in the
    // CRDT too would mean the document list could not read it without loading
    // and merging every document it lists.
    expect(signedIn.email).toBeTruthy();

    const workspace = await app.createFirstWorkspace(slug);
    const created = await app.createDocument(workspace.id, 'Untitled');

    await page.goto(`/w/${slug}/d/${created.id}`);

    const title = page.getByRole('textbox', { name: 'Document title' });
    await title.fill('Deployment runbook');
    // Waited for: `page.goto` is a full navigation and cancels a request still
    // in flight. A slow dev server used to finish the save first; `next start`
    // on the hosted stack did not, and the title was never saved.
    const saved = page.waitForResponse(
      (response) => response.url().includes('document.update') && response.ok(),
    );
    await title.blur();
    await saved;

    await page.goto(`/w/${slug}/d`);
    await expect(page.getByRole('link', { name: /Deployment runbook/ })).toBeVisible();
  });
});

async function addCollaborator(
  app: {
    createAccount: (a: { name: string; email: string; password: string }) => Promise<void>;
    verifyEmail: (e: string) => Promise<void>;
  },
  db: Database,
  workspaceId: string,
  tag: string,
): Promise<{ email: string; password: string }> {
  const account = {
    name: 'Grace Hopper',
    email: `e2e-${tag}-${Date.now().toString(36)}@stoop.test`,
    password: PASSWORD,
  };

  await app.createAccount(account);
  await app.verifyEmail(account.email);
  await db`
    insert into members (workspace_id, user_id, role)
    select ${workspaceId}::uuid, id, 'member' from users where email = ${account.email}
  `;

  return account;
}

async function signInSecondBrowser(
  browser: Browser,
  account: { email: string; password: string },
): Promise<Page> {
  const context = await browser.newContext({ baseURL: WEB_ORIGIN });
  const page = await context.newPage();

  await signInContext(context, account);

  return page;
}

/**
 * The editor's text, without other people's name badges.
 *
 * A caret label is real rendered text that a person is meant to see and no
 * assertion about the *document* should read. Stripping it on a clone keeps the
 * live DOM untouched, so the editor is not disturbed by being measured.
 */
async function documentText(editor: import('@playwright/test').Locator): Promise<string> {
  return editor.evaluate((element) => {
    const clone = element.cloneNode(true) as HTMLElement;
    for (const label of clone.querySelectorAll('.collaboration-carets__label')) label.remove();
    return clone.textContent ?? '';
  });
}
