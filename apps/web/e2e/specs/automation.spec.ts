import { expect, stateNamed, test } from '../fixtures';

/**
 * Automation rules, end to end.
 *
 * The unit tests cover what the engine refuses. This covers the one thing they
 * cannot: that a rule created through the product actually fires, against a
 * real database, a real bus and the real procedure layer — with the action
 * carried out as the person who wrote the rule.
 *
 * The engine rides published events, and a publish happens after commit, so
 * every assertion here polls rather than reading once. That is not a
 * concession: an automation is asynchronous by design, and a test that expected
 * it to be immediate would be asserting something the product does not promise.
 */
test.describe('automations', () => {
  test('a rule fires on a work item created afterwards', async ({ app, db, signedIn, slug }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const project = await app.createProject(workspace.id, 'Platform');

    await app.call('automation.create', {
      workspaceId: workspace.id,
      name: 'Everything new is urgent',
      trigger: { type: 'work_item.created' },
      actions: [{ type: 'set_priority', params: { priority: 'urgent' } }],
    });

    const todo = stateNamed(project, 'Todo');
    const item = await app.createWorkItem(workspace.id, project.id, 'Order more coffee', todo.id);

    await expect
      .poll(
        async () => {
          const [row] = await db`select priority from work_items where id = ${item.id}`;
          return row?.priority;
        },
        { timeout: 15_000 },
      )
      .toBe('urgent');

    // And the rule records that it ran, which is what somebody debugging one
    // looks at first.
    const [rule] = await db`
      select last_run_status, run_count from automations where workspace_id = ${workspace.id}
    `;
    expect(rule?.last_run_status).toBe('success');
    expect(Number(rule?.run_count)).toBeGreaterThan(0);
  });

  test('a condition that does not hold stops the rule', async ({ app, db, signedIn, slug }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const project = await app.createProject(workspace.id, 'Platform');

    await app.call('automation.create', {
      workspaceId: workspace.id,
      name: 'Only bugs are urgent',
      trigger: { type: 'work_item.created' },
      conditions: [{ field: 'title', operator: 'contains', value: 'bug' }],
      actions: [{ type: 'set_priority', params: { priority: 'urgent' } }],
    });

    const todo = stateNamed(project, 'Todo');
    const item = await app.createWorkItem(workspace.id, project.id, 'Order more coffee', todo.id);

    // Waited out rather than checked once: "it did not happen" is only
    // meaningful after the window in which it would have.
    await new Promise((done) => setTimeout(done, 3_000));

    const [row] = await db`select priority from work_items where id = ${item.id}`;
    expect(row?.priority).toBe('none');
  });

  test('a rule does not react to its own writes', async ({ app, db, signedIn, slug }) => {
    /**
     * The property the whole design turns on.
     *
     * This rule is written to loop: it triggers on an update and performs one.
     * Without the origin guard it would run until something stopped it, and the
     * `run_count` below would climb without bound. It should run exactly once —
     * for the person's update — and not at all for its own.
     */
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const project = await app.createProject(workspace.id, 'Platform');
    const todo = stateNamed(project, 'Todo');
    const item = await app.createWorkItem(workspace.id, project.id, 'Bleed the radiators', todo.id);

    await app.call('automation.create', {
      workspaceId: workspace.id,
      name: 'A rule that would eat itself',
      trigger: { type: 'work_item.updated' },
      actions: [{ type: 'set_priority', params: { priority: 'high' } }],
    });

    await app.call('workItem.update', {
      workspaceId: workspace.id,
      id: item.id,
      title: 'Bleed the radiators, properly',
    });

    await expect
      .poll(
        async () => {
          const [row] = await db`select priority from work_items where id = ${item.id}`;
          return row?.priority;
        },
        { timeout: 15_000 },
      )
      .toBe('high');

    // Long enough that a loop running every few hundred milliseconds would be
    // unmistakable in the count.
    await new Promise((done) => setTimeout(done, 3_000));

    const [rule] = await db`
      select run_count from automations where workspace_id = ${workspace.id}
    `;
    expect(Number(rule?.run_count)).toBe(1);
  });
});
