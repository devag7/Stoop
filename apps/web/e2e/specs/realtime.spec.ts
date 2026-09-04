import type { Browser, Page } from '@playwright/test';
import { WEB_ORIGIN } from '../env';
import { PASSWORD, column, expect, stateNamed, test } from '../fixtures';

/**
 * Phase 2's exit criterion: two browsers, one board, no reload.
 *
 * This is the test the whole phase is for. Everything else — the topic algebra,
 * the reference counting, the write counter, the gateway's membership check —
 * exists so that a card someone else drags appears here, and appears quickly.
 *
 * Two real browser contexts rather than two tabs. A tab shares cookies, a
 * service worker and a process with its sibling, and would let a bug where the
 * update travels through some shared client state pass as if it had crossed the
 * network.
 */

/** What "feels alive" is allowed to cost, end to end, in CI. */
const PROPAGATION_BUDGET_MS = 3_000;

test.describe('realtime', () => {
  test('a card moved in one browser appears in another without a reload', async ({
    page,
    app,
    signedIn,
    slug,
    db,
    browser,
  }) => {
    expect(signedIn.email).toBeTruthy();

    const workspace = await app.createFirstWorkspace(slug);
    const project = await app.createProject(workspace.id, 'Design System');
    const todo = stateNamed(project, 'Todo');
    const inProgress = stateNamed(project, 'In Progress');
    const item = await app.createWorkItem(workspace.id, project.id, 'Bleed the radiators', todo.id);

    // A second person in the same workspace. Added by inserting the membership
    // row rather than through an invitation flow: invitations are their own
    // feature with their own tests, and borrowing them here would make this
    // spec fail for reasons that have nothing to do with realtime.
    const watcher = {
      name: 'Grace Hopper',
      email: `e2e-watcher-${Date.now().toString(36)}@sprintwire.test`,
      password: PASSWORD,
    };
    await app.createAccount(watcher);
    await app.verifyEmail(watcher.email);
    await db`
      insert into members (workspace_id, user_id, role)
      select ${workspace.id}::uuid, id, 'member' from users where email = ${watcher.email}
    `;

    const second = await signInSecondBrowser(browser, watcher);

    try {
      await Promise.all([
        page.goto(`/w/${slug}/p/${project.id}`),
        second.goto(`/w/${slug}/p/${project.id}`),
      ]);

      // Both are looking at the same board before anything moves. Without this
      // the assertion below could pass on a board that simply loaded late.
      await expect(column(page, todo.name)).toContainText('Bleed the radiators');
      await expect(column(second, todo.name)).toContainText('Bleed the radiators');

      const startedAt = Date.now();

      // Moved through the procedure the board calls, not by dragging it.
      //
      // The property under test is that a change made *anywhere* reaches this
      // browser — over the socket, with no reload. Driving it through the drag
      // would make this spec fail whenever the drag does, and the drag has its
      // own spec and its own known flake. It would also be a weaker test: the
      // API path is the one an importer, a webhook and the AI agent all take.
      await app.moveWorkItem(workspace.id, item.id, inProgress.id, 0);

      // The second browser is never told to reload, and never refetches on
      // focus — `refetchOnWindowFocus` is off. The only way this can pass is
      // over the socket.
      await expect(column(second, inProgress.name)).toContainText('Bleed the radiators', {
        timeout: PROPAGATION_BUDGET_MS,
      });

      const elapsed = Date.now() - startedAt;
      // Reported rather than asserted tightly. The budget above is the contract;
      // this line is what tells you the number is drifting before it breaks.
      // biome-ignore lint/suspicious/noConsoleLog: the measurement is the point.
      console.log(`realtime: propagated in ${elapsed}ms`);

      await expect(column(second, todo.name)).not.toContainText('Bleed the radiators');
    } finally {
      await second.context().close();
    }
  });

  test('a card created in one browser appears in another without a reload', async ({
    page,
    app,
    signedIn,
    slug,
    db,
    browser,
  }) => {
    /**
     * The other half of "the board is alive", and the half that was missing.
     *
     * `workItem.move` was the only procedure in the router that announced
     * anything — creating an item, changing its state from the detail view,
     * assigning it, or deleting it all committed in silence. Two people on one
     * board saw each other's *drags* and nothing else, and the Phase 2 exit
     * criterion did not catch it because it drives `workItem.move`, which is
     * precisely the one path that emitted.
     */
    expect(signedIn.email).toBeTruthy();

    const workspace = await app.createFirstWorkspace(slug);
    const project = await app.createProject(workspace.id, 'Design System');
    const todo = stateNamed(project, 'Todo');

    const watcher = {
      name: 'Grace Hopper',
      email: `e2e-create-${Date.now().toString(36)}@sprintwire.test`,
      password: PASSWORD,
    };
    await app.createAccount(watcher);
    await app.verifyEmail(watcher.email);
    await db`
      insert into members (workspace_id, user_id, role)
      select ${workspace.id}::uuid, id, 'member' from users where email = ${watcher.email}
    `;

    const second = await signInSecondBrowser(browser, watcher);

    try {
      await Promise.all([
        page.goto(`/w/${slug}/p/${project.id}`),
        second.goto(`/w/${slug}/p/${project.id}`),
      ]);

      // Both are on the board first, so the assertion cannot pass on a load.
      await expect(column(second, todo.name)).toBeVisible();

      await app.createWorkItem(workspace.id, project.id, 'Order more coffee', todo.id);

      await expect(column(second, todo.name)).toContainText('Order more coffee', {
        timeout: PROPAGATION_BUDGET_MS,
      });
    } finally {
      await second.context().close();
    }
  });

  test('presence shows the other person on the board', async ({
    page,
    app,
    signedIn,
    slug,
    db,
    browser,
  }) => {
    expect(signedIn.email).toBeTruthy();

    const workspace = await app.createFirstWorkspace(slug);
    const project = await app.createProject(workspace.id, 'Design System');

    const watcher = {
      name: 'Grace Hopper',
      email: `e2e-presence-${Date.now().toString(36)}@sprintwire.test`,
      password: PASSWORD,
    };
    await app.createAccount(watcher);
    await app.verifyEmail(watcher.email);
    await db`
      insert into members (workspace_id, user_id, role)
      select ${workspace.id}::uuid, id, 'member' from users where email = ${watcher.email}
    `;

    const second = await signInSecondBrowser(browser, watcher);

    try {
      await page.goto(`/w/${slug}/p/${project.id}`);
      await second.goto(`/w/${slug}/p/${project.id}`);

      // Two people on one board is two avatars, on both screens.
      await expect(page.getByRole('group', { name: /2 people here/ })).toBeVisible({
        timeout: PROPAGATION_BUDGET_MS,
      });
      await expect(second.getByRole('group', { name: /2 people here/ })).toBeVisible({
        timeout: PROPAGATION_BUDGET_MS,
      });
    } finally {
      await second.context().close();
    }
  });
});

/**
 * A second browser, signed in as someone else.
 *
 * Its own context, so it carries its own cookie jar — sharing one would make
 * both pages the same person and the test meaningless.
 */
async function signInSecondBrowser(
  browser: Browser,
  account: { email: string; password: string },
): Promise<Page> {
  const context = await browser.newContext({ baseURL: WEB_ORIGIN });
  const page = await context.newPage();

  const response = await page.request.post('/api/auth/sign-in/email', {
    headers: { origin: WEB_ORIGIN },
    data: { email: account.email, password: account.password },
  });
  expect(
    response.ok(),
    `the second browser could not sign in: ${response.status()} ${await response.text()}`,
  ).toBeTruthy();

  return page;
}
