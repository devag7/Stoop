import { HOSTED } from '../env';
import { expect, fillWhenReady, test } from '../fixtures';

/** The hosted edition's `/` is the public landing page, by design (`lib/edition.ts`). */
const LANDING_PAGE_AT_ROOT = 'the hosted edition serves its landing page at /';

test.describe('auth guard', () => {
  test('an unauthenticated visitor is sent to sign-in and returned afterwards', async ({
    page,
    app,
    account,
  }) => {
    await app.createAccount(account);
    await app.verifyEmail(account.email);

    // No session: the workspace page must not render, not even long enough to
    // leak the name of a workspace this visitor may not be a member of.
    await page.goto('/w/anything');
    await expect(page).toHaveURL(`/sign-in?next=${encodeURIComponent('/w/anything')}`);

    // Hydration before the click. Sign-in is controlled, so a value that
    // survives being typed is proof the submit handler is attached — without
    // it the click lands on an inert button, nothing navigates, and the failure
    // reads as "the redirect did not happen".
    await fillWhenReady(page.getByLabel('Email'), account.email);
    await fillWhenReady(page.getByLabel('Password'), account.password);
    await page.getByRole('button', { name: 'Sign in' }).click();

    // Back to where they were headed, not dumped on a generic landing page.
    //
    // Polled through a check that reads the form's own error, because this
    // spec has been intermittently failing with nothing but "the URL is still
    // /sign-in" — which is true of a rejected password, a rate limit, an
    // unverified email and a redirect that did not fire, and distinguishes
    // none of them.
    await expect
      .poll(
        async () => {
          if (page.url().endsWith('/w/anything')) return 'arrived';
          // `role="alert"` only, and only when it actually says something.
          //
          // The first version also matched `.text-danger`, which the text field
          // renders empty as its error slot — so it reported "refused" the
          // instant the page loaded, and failed before the sign-in had a chance
          // to finish. A diagnostic that fires on the happy path is worse than
          // none: it turned a green run red on CI and pointed at the wrong
          // thing while doing it.
          const alert = page.getByRole('alert');
          if (await alert.count()) {
            const said = (await alert.first().innerText()).trim();
            if (said) return `sign-in refused: ${said}`;
          }
          return 'waiting';
        },
        // Generous because the destination is compiled on first visit. `push`
        // only changes the URL once the route's payload has arrived, and a cold
        // compile of `/w/[workspaceSlug]` on a loaded CI runner has taken most
        // of fifteen seconds on its own — which is what this was, reported as
        // "waiting": no error, no navigation, just not yet.
        { timeout: 45_000 },
      )
      .toBe('arrived');
  });

  test('an unauthenticated visitor to the root path is sent to sign-in', async ({ page }) => {
    test.skip(HOSTED, LANDING_PAGE_AT_ROOT);
    await page.goto('/');
    await expect(page).toHaveURL('/sign-in');
  });

  test('a signed-in visitor to the root path is sent to their workspaces', async ({
    page,
    signedIn,
  }) => {
    test.skip(HOSTED, LANDING_PAGE_AT_ROOT);
    expect(signedIn.email).toBeTruthy();
    await page.goto('/');
    await expect(page).toHaveURL('/w');
  });
});

/**
 * A one-line security property, and a one-line test for it.
 *
 * `next` is attacker-controlled — it arrives in a link. If sign-in followed it
 * anywhere, `/sign-in?next=https://evil.example` would take somebody who has
 * just typed their password straight onto someone else's page, with the
 * sign-in still fresh in their mind and the URL bar showing where they started.
 * The rule is that `next` is honoured only when it is a same-site *path*.
 */
test.describe('open redirect', () => {
  for (const hostile of [
    'https://evil.example',
    '//evil.example',
    'javascript:alert(1)',
    'http://127.0.0.1:9/stolen',
  ]) {
    test(`signing in with next=${hostile} stays on this site`, async ({ page, app, account }) => {
      await app.createAccount(account);
      await app.verifyEmail(account.email);

      await page.goto(`/sign-in?next=${encodeURIComponent(hostile)}`);
      await page.getByLabel('Email').fill(account.email);
      await page.getByLabel('Password').fill(account.password);
      await page.getByRole('button', { name: 'Sign in' }).click();

      // Rejected outright and replaced with the default landing path.
      await expect(page).toHaveURL('/w');
    });
  }

  test('the sign-in callback holds to the same rule', async ({ page, signedIn }) => {
    expect(signedIn.email).toBeTruthy();
    await page.goto(`/auth/callback?next=${encodeURIComponent('//evil.example')}`);
    await expect(page).toHaveURL('/w');
  });
});

test('a page deep inside a workspace sends a signed-out visitor to sign-in, and back', async ({
  page,
}) => {
  // Answered before anything renders: the shell never shows to a stranger.
  const response = await page.request.get('/w/acme/c/123?thread=9', { maxRedirects: 0 });
  expect(response.status()).toBe(307);
  expect(response.headers().location).toContain(
    `/sign-in?next=${encodeURIComponent('/w/acme/c/123?thread=9')}`,
  );
});
