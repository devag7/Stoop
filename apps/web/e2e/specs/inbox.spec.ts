import { expect, test } from '../fixtures';

/**
 * The unified inbox.
 *
 * "Unified" is a claim about tables, not about a screen: a chat mention, an
 * assignment and a review request are rows in one `notifications` table, and
 * the inbox is a read of it in one order. These tests check both halves — that
 * a chat mention lands in that table, and that the inbox reads from it.
 */
test.describe('inbox', () => {
  test('a chat mention writes into the same table the inbox reads', async ({
    page,
    app,
    db,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');

    // A colleague, seeded directly: the mention path drops the author's own,
    // so proving it needs somebody else in the workspace.
    const [colleague] = await db`
      insert into users (name, email, email_verified)
      values ('Grace Hopper', ${`grace-${Date.now()}@example.com`}, true)
      returning id
    `;
    await db`
      insert into members (workspace_id, user_id, role)
      values (${workspace.id}, ${colleague?.id}, 'member')
    `;

    await app.sendMessage(workspace.id, channel.id, 'ready for review', [
      { type: 'user', id: String(colleague?.id) },
    ]);

    // Not a chat-specific mechanism, and not a chat-specific table.
    const rows = await db`
      select type, entity_type from notifications
      where workspace_id = ${workspace.id} and user_id = ${colleague?.id}
    `;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.type).toBe('mention');
    expect(rows[0]?.entity_type).toBe('message');

    await page.goto(`/w/${slug}/inbox`);
    await expect(page).toHaveURL(/inbox/);
  });

  test('the inbox shows what is addressed to the caller', async ({
    page,
    app,
    db,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);

    const [me] = await db`select id from users where email = ${signedIn.email}`;
    await db`
      insert into notifications (workspace_id, user_id, type, entity_type, entity_id, title)
      values (${workspace.id}, ${me?.id}, 'mention', 'message', gen_random_uuid(), 'You were mentioned')
    `;

    await page.goto(`/w/${slug}/inbox`);
    await expect(page.getByText('You were mentioned')).toBeVisible({ timeout: 10_000 });
  });
});
