import { WEB_ORIGIN } from '../env';
import { expect, fillWhenReady, test } from '../fixtures';

/**
 * How long to wait for a stored key to appear in the list.
 *
 * Generous because the cost here is a cold Next compile of the settings route
 * plus a mutation and a refetch, and on a loaded CI runner that has exceeded
 * ten seconds — it went flaky there while passing every time locally. This is a
 * slow start rather than a race, so waiting longer is the honest fix; a
 * different signal to wait on would not make the compile faster.
 */
const KEY_SAVED = { timeout: 30_000 };

/**
 * Wait for a stored key, and say why if it never arrives.
 *
 * The form renders the mutation's error, and without checking it first a failed
 * create presents as `getByText('ends WXYZ')` — "element(s) not found" — which
 * says nothing about the cause. This spec has gone flaky under full-suite load
 * twice; catching the message is what will make the next occurrence
 * diagnosable rather than another shrug.
 */
/**
 * Type a provider key and submit it, once the form can actually receive it.
 *
 * `fill` writes to the DOM and `click` waits for actionability, and neither
 * waits for React to have attached its handlers. Before hydration the click
 * lands on a button that is visible, enabled and inert — the mutation never
 * fires, so there is no key and no error either, which is exactly what the
 * diagnostic reported from CI: "waiting".
 *
 * The field is controlled, so its value only survives if `onChange` ran.
 * Asserting it is therefore a hydration check that costs nothing and does not
 * depend on a timeout being long enough.
 */
async function addProviderKey(page: import('@playwright/test').Page, secret: string) {
  const field = page.getByLabel('API key');
  const submit = page.getByRole('button', { name: 'Add key' });

  /**
   * Wait on the button, not the field.
   *
   * `fillWhenReady` asserts the field's value, and before hydration that
   * assertion reads the DOM — which holds typed text whether or not React's
   * `onChange` ran. If React then hydrates and reconciles the controlled input
   * back to its empty state, the value is gone, `Add key` is disabled again
   * (`needsKey && !key.trim()`), and the click lands on nothing: no request, no
   * error, and the poll below reads "waiting" for thirty seconds. That is the
   * shape this spec kept flaking in on CI.
   *
   * The button cannot pass early. The server renders it disabled — there is no
   * key and no workspace id yet — and only React, having run `onChange` with the
   * workspace loaded, enables it. So enabled means hydrated, and the fill is
   * retried until it is rather than trusted once.
   */
  await expect(async () => {
    await fillWhenReady(field, secret);
    await expect(submit).toBeEnabled({ timeout: 2_000 });
  }).toPass({ timeout: KEY_SAVED.timeout });

  await submit.click();
}

async function expectKeySaved(page: import('@playwright/test').Page, hint: string) {
  const failure = page.locator('p.text-danger');
  await expect
    .poll(
      async () => {
        if (await page.getByText(`ends ${hint}`).count()) return 'saved';
        const shown = await failure.count();
        return shown ? `create failed: ${await failure.first().innerText()}` : 'waiting';
      },
      { timeout: KEY_SAVED.timeout },
    )
    .toBe('saved');
}

/**
 * The assistant, as far as it can be driven without a model.
 *
 * No provider is called here and none should be: an end-to-end suite that
 * needed an API key would be unrunnable in CI and non-deterministic everywhere
 * else. What is proved is the half that is ours — that a workspace with no key
 * says so instead of failing on submit, that a key added through the UI is
 * encrypted on the way into the database, and that adding one turns the
 * assistant on.
 *
 * The database assertion is the point of doing this end to end rather than in a
 * unit test. Encryption happening is not observable from the UI, by design.
 */
test.describe('assistant', () => {
  test('says what is missing rather than failing when there is no key', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    await app.createFirstWorkspace(slug);

    await page.goto(`/w/${slug}/assistant`);

    await expect(page.getByText('The assistant needs a provider key.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Settings → AI' })).toBeVisible();
    // And no input to type a question nobody can answer into.
    await expect(page.getByLabel('Ask the assistant')).toHaveCount(0);
  });

  test('a key added through the UI reaches the database encrypted', async ({
    page,
    app,
    db,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);

    await page.goto(`/w/${slug}/settings/ai`);
    await expect(page.getByRole('heading', { name: 'AI provider keys' })).toBeVisible();

    const secret = 'sk-ant-e2e-not-a-real-key-WXYZ';
    await addProviderKey(page, secret);

    await expectKeySaved(page, 'WXYZ');

    const rows = await db`
      select provider, label, hint, ciphertext, iv, auth_tag, key_version
      from ai_keys where workspace_id = ${workspace.id}
    `;

    expect(rows).toHaveLength(1);
    expect(rows[0]?.provider).toBe('anthropic');
    // Four characters, and only from the end — a prefix would identify nothing
    // while looking like it did, since every Anthropic key starts `sk-ant-`.
    expect(rows[0]?.hint).toBe('WXYZ');

    // The assertion this whole test exists for: the credential is not in the
    // column, in any encoding.
    const stored = Buffer.from(rows[0]?.ciphertext as Buffer);
    expect(stored.toString('utf8')).not.toContain(secret);
    expect(stored.toString('utf8')).not.toContain('sk-ant');
    expect(stored.length).toBeGreaterThan(0);
    expect(Buffer.from(rows[0]?.auth_tag as Buffer).length).toBe(16);
    expect(Buffer.from(rows[0]?.iv as Buffer).length).toBe(12);
  });

  test('adding a key turns the assistant on', async ({ page, app, signedIn, slug }) => {
    expect(signedIn.email).toBeTruthy();
    await app.createFirstWorkspace(slug);

    await page.goto(`/w/${slug}/settings/ai`);
    await addProviderKey(page, 'sk-ant-e2e-not-a-real-key-1234');
    await expectKeySaved(page, '1234');

    await page.goto(`/w/${slug}/assistant`);

    await expect(page.getByLabel('Ask the assistant')).toBeVisible();
    await expect(page.getByText('Ask about this workspace.')).toBeVisible();
  });

  test('the turn route is mounted, and validates before it does anything', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    // The route lives outside tRPC, so nothing else in this suite touches it —
    // and a route that is not mounted returns a Next 404 that looks exactly
    // like a bad request from the panel. Driving a real turn would need a real
    // provider key, so this proves the two things that can be proved without
    // one: it is there, and it refuses a malformed body itself rather than
    // passing it to the driver.
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);

    const bad = await page.request.post('/api/ai/turn', {
      data: { workspaceId: workspace.id, prompt: '', provider: 'mystery', model: '' },
    });
    expect(bad.status()).toBe(400);
    expect(await bad.json()).toMatchObject({ error: 'Some values were not valid.' });

    // A well-formed body for a workspace the caller is not in is not found,
    // never forbidden — a workspace id must not be confirmable by probing it.
    const elsewhere = await page.request.post('/api/ai/turn', {
      data: {
        workspaceId: '00000000-0000-4000-8000-0000000000ff',
        prompt: 'hello',
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
      },
    });
    expect(elsewhere.status()).toBe(404);
  });

  test('the turn route refuses a caller who is not signed in', async ({ browser }) => {
    // A fresh context, so no session cookie. The panel is behind auth; the
    // route is a URL and does not know that.
    const context = await browser.newContext({ baseURL: WEB_ORIGIN });
    const response = await context.request.post('/api/ai/turn', {
      data: {
        workspaceId: '00000000-0000-4000-8000-0000000000ff',
        prompt: 'hi',
        provider: 'anthropic',
        model: 'x',
      },
      failOnStatusCode: false,
    });
    expect(response.status()).toBe(401);
    await context.close();
  });

  test('a key saved while the list is still loading appears without a reload', async ({
    page,
    app,
    signedIn,
    slug,
  }) => {
    // The page's first read of the key list, held back so the save lands while
    // it is still in flight. Refreshing the list used to join that read, which
    // answered from before the key existed, and the key never appeared: the
    // "flaky" test above, which only lost this race now and then.
    expect(signedIn.email).toBeTruthy();
    await app.createFirstWorkspace(slug);

    let held = false;
    await page.route('**/api/trpc/**', async (route) => {
      const url = route.request().url();
      if (held || route.request().method() !== 'GET' || !url.includes('aiKey.list')) {
        await route.continue();
        return;
      }
      held = true;
      // Asked now, answered late: the server reads the list before the key is
      // saved, and the page only hears back after the save has finished.
      const response = await route.fetch();
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      await route.fulfill({ response }).catch(() => {
        // The page gave up on it (cancelled): nothing left to deliver.
      });
    });

    await page.goto(`/w/${slug}/settings/ai`);
    await addProviderKey(page, 'sk-ant-e2e-not-a-real-key-RACE');
    await expectKeySaved(page, 'RACE');
    expect(held).toBe(true);
  });

  test('revoking a key takes the assistant away again', async ({ page, app, signedIn, slug }) => {
    // Revoking has to take effect on the next request, not at the next restart.
    // A key that is still usable after being revoked is the whole reason the
    // gateway holds no credentials.
    expect(signedIn.email).toBeTruthy();
    await app.createFirstWorkspace(slug);

    await page.goto(`/w/${slug}/settings/ai`);
    await addProviderKey(page, 'sk-ant-e2e-not-a-real-key-5678');
    await expectKeySaved(page, '5678');

    await page.getByRole('button', { name: 'Revoke' }).click();
    // The provider-key section's own empty state, not a bare "None yet." — the
    // API token section below renders that too, and matching it made this wait
    // return before the revoke had happened.
    await expect(
      page.getByText('None yet. The assistant is unavailable until there is one.'),
    ).toBeVisible(KEY_SAVED);

    await page.goto(`/w/${slug}/assistant`);
    await expect(page.getByText('The assistant needs a provider key.')).toBeVisible();
  });

  test('a token is shown once and never again', async ({ page, app, signedIn, slug }) => {
    // No read path can reconstruct one, so this screen genuinely cannot show it
    // a second time — and a user who navigates away without copying it has to
    // make another. Saying so on the screen is the only warning there can be.
    expect(signedIn.email).toBeTruthy();
    await app.createFirstWorkspace(slug);

    await page.goto(`/w/${slug}/settings/ai`);

    // Hydration, for the reason `addProviderKey` explains — and gated the same
    // way, on the button rather than the field. A value that "survives" being
    // typed proves nothing before hydration, because until React attaches it
    // the DOM keeps whatever was typed. `Create token` is rendered disabled
    // without a workspace id, which only the hydrated client ever has, so
    // enabled means the handlers are live.
    const createToken = page.getByRole('button', { name: 'Create token' });
    await expect(async () => {
      await fillWhenReady(page.getByLabel('What is it for'), 'Claude Desktop');
      await expect(createToken).toBeEnabled({ timeout: 2_000 });
    }).toPass({ timeout: KEY_SAVED.timeout });

    await createToken.click();

    await expect(page.getByText('Copy this now. It cannot be shown again.')).toBeVisible(KEY_SAVED);
    // The config block is filled in, so nobody has to assemble it by hand.
    await expect(page.getByText('STOOP_WORKSPACE_ID')).toBeVisible();

    await page.getByRole('button', { name: 'Done' }).click();
    await page.reload();

    // Listed, but the credential is gone.
    await expect(page.getByText('Claude Desktop')).toBeVisible();
    await expect(page.getByText('Copy this now.')).toHaveCount(0);
    await expect(page.locator('text=stp_live_')).toHaveCount(0);
  });
});
