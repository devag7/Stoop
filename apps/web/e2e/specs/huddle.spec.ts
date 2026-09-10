import type { Page } from '@playwright/test';
import { WEB_ORIGIN } from '../env';
import { type Database, PASSWORD, expect, test } from '../fixtures';

/**
 * Huddles, with two browsers and a synthetic microphone.
 *
 * Everything else about huddles is covered by unit tests: the roster and its
 * expiry, the mesh ceiling, the signalling relay, who may join, what happens
 * when a socket dies. None of that answers the only question anybody actually
 * has, which is whether audio arrives.
 *
 * It is answered here by the one thing that cannot be faked from the outside:
 * the `<audio data-peer>` element exists only once `ontrack` has fired on a
 * peer connection, which happens when a remote media track has been negotiated
 * and delivered. Its presence in *both* browsers means the offer, the answer
 * and the ICE candidates all crossed, and that the media path came up in both
 * directions — not merely that a Join button was clicked.
 *
 * The fake capture device comes from the `chromium-media` project in
 * `playwright.config.ts`. See the note there for why it is not simply on for
 * the whole suite.
 *
 * ## When this skips
 *
 * Chromium's fake microphone works on Linux, which is where CI runs it. On
 * macOS the same flags produce a `getUserMedia` that either rejects with
 * `NotSupportedError` or never returns at all — a property of the browser
 * build, not of anything here. Rather than let that present as a huddle
 * failure, each test asks the browser for a track first and skips with the
 * reason when it cannot have one. A skip that names its cause is worth more
 * than a red test that names the wrong one.
 */

const CALL_BUDGET_MS = 20_000;

/**
 * Can this browser produce a microphone track at all?
 *
 * Raced against a timeout because the failure mode being detected includes
 * "never answers" — see the note above. The stream is stopped immediately; it
 * exists only to prove a device is there.
 */
async function hasMicrophone(view: Page): Promise<boolean> {
  return view.evaluate(
    ([timeoutMs]) =>
      Promise.race([
        navigator.mediaDevices
          .getUserMedia({ audio: true })
          .then((stream) => {
            for (const track of stream.getTracks()) track.stop();
            return true;
          })
          .catch(() => false),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), timeoutMs)),
      ]),
    [5_000] as const,
  );
}

const NO_MICROPHONE =
  'this browser build has no fake microphone — Chromium supports one on Linux, where CI runs this';

test.describe('huddles', () => {
  test('two people in a huddle receive each other’s audio', async ({
    page,
    browser,
    app,
    db,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();

    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');

    const collaborator = await addCollaborator(app, db, workspace.id, 'huddle');
    const second = await signInSecondBrowser(browser, collaborator);
    // Joining the channel is what puts the second person in a position to
    // huddle in it; the button is only offered to members.
    await joinChannel(second, workspace.id, channel.id);

    try {
      await page.goto(`/w/${slug}/c/${channel.id}`);
      await second.goto(`/w/${slug}/c/${channel.id}`);

      for (const view of [page, second]) {
        await expect(view.getByRole('heading', { name: 'Engineering' })).toBeVisible();
      }

      test.skip(!(await hasMicrophone(page)), NO_MICROPHONE);

      // The first person starts it from the header. Until somebody does, there
      // is no huddle and no panel — which is the whole point of the button
      // living there.
      await page.getByRole('button', { name: 'Start a huddle' }).click();
      await expect(page.getByRole('region', { name: 'Huddle' })).toBeVisible();

      // The second browser learns about it over the socket, without a reload.
      const secondPanel = second.getByRole('region', { name: 'Huddle' });
      await expect(secondPanel).toBeVisible({ timeout: CALL_BUDGET_MS });
      await secondPanel.getByRole('button', { name: 'Join' }).click();

      // The assertion the whole file exists for, made in both directions. One
      // side receiving audio would be consistent with a half-open connection;
      // both sides receiving it is a working call.
      for (const view of [page, second]) {
        await expect(view.locator('audio[data-peer]').first()).toBeAttached({
          timeout: CALL_BUDGET_MS,
        });
      }

      // And the track is real — an element with no stream attached would
      // satisfy the locator above and carry no sound.
      for (const view of [page, second]) {
        await expect
          .poll(() => remoteAudioTracks(view), { timeout: CALL_BUDGET_MS })
          .toBeGreaterThan(0);
      }
    } finally {
      await second.context().close();
    }
  });

  test('leaving takes you off everyone else’s roster', async ({
    page,
    browser,
    app,
    db,
    signedIn,
    slug,
  }) => {
    // The failure this guards is the one people notice: somebody hangs up and
    // stays on screen as a tile with no audio, which nobody can remove.
    expect(signedIn.email).toBeTruthy();

    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');

    const collaborator = await addCollaborator(app, db, workspace.id, 'leave');
    const second = await signInSecondBrowser(browser, collaborator);
    await joinChannel(second, workspace.id, channel.id);

    try {
      await page.goto(`/w/${slug}/c/${channel.id}`);
      await second.goto(`/w/${slug}/c/${channel.id}`);
      await expect(page.getByRole('heading', { name: 'Engineering' })).toBeVisible();

      test.skip(!(await hasMicrophone(page)), NO_MICROPHONE);

      await page.getByRole('button', { name: 'Start a huddle' }).click();
      const secondPanel = second.getByRole('region', { name: 'Huddle' });
      await expect(secondPanel).toBeVisible({ timeout: CALL_BUDGET_MS });
      await secondPanel.getByRole('button', { name: 'Join' }).click();

      await expect(page.locator('audio[data-peer]').first()).toBeAttached({
        timeout: CALL_BUDGET_MS,
      });

      await second.getByRole('button', { name: 'Leave' }).click();

      // Their audio element goes with them, rather than lingering until an ICE
      // timeout that may never come.
      await expect(page.locator('audio[data-peer]')).toHaveCount(0, {
        timeout: CALL_BUDGET_MS,
      });
    } finally {
      await second.context().close();
    }
  });
});

/** How many remote audio tracks this page is actually receiving. */
async function remoteAudioTracks(view: Page): Promise<number> {
  return view.evaluate(() => {
    let total = 0;
    for (const element of document.querySelectorAll('audio[data-peer]')) {
      const stream = (element as HTMLAudioElement).srcObject as MediaStream | null;
      total += stream?.getAudioTracks().length ?? 0;
    }
    return total;
  });
}

async function joinChannel(view: Page, workspaceId: string, channelId: string): Promise<void> {
  const response = await view.request.post('/api/trpc/channel.join', {
    data: { json: { workspaceId, id: channelId } },
  });
  expect(response.ok(), `the second browser could not join the channel: ${response.status()}`).toBe(
    true,
  );
}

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
    email: `e2e-${tag}-${Date.now().toString(36)}@sprintwire.test`,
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
  browser: import('@playwright/test').Browser,
  account: { email: string; password: string },
): Promise<Page> {
  const context = await browser.newContext({ baseURL: WEB_ORIGIN });
  const view = await context.newPage();

  const response = await view.request.post('/api/auth/sign-in/email', {
    headers: { origin: WEB_ORIGIN },
    data: { email: account.email, password: account.password },
  });
  expect(
    response.ok(),
    `the second browser could not sign in: ${response.status()} ${await response.text()}`,
  ).toBeTruthy();

  return view;
}
