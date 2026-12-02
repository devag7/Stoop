import { expect, test } from '../fixtures';

/**
 * The server's first render and the browser's must agree.
 *
 * The live site logged React #418 ("server rendered HTML didn't match the
 * client") after sign-in on Dec 2. A mismatch makes React throw away the
 * server's HTML and render again, which flashes and can drop what someone
 * already typed. The development build names the element that differed, so
 * this reads the console rather than counting page errors.
 *
 * The server runs in UTC; people do not. Each page is opened in two browser
 * time zones, because "Today", greetings and clock times are the usual
 * culprits.
 */
for (const timezoneId of ['UTC', 'Asia/Kolkata']) {
  test(`signed-in pages hydrate cleanly in ${timezoneId}`, async ({
    browser,
    page,
    app,
    signedIn,
    slug,
  }) => {
    expect(signedIn.email).toBeTruthy();
    const workspace = await app.createFirstWorkspace(slug);
    const channel = await app.createChannel(workspace.id, 'Engineering');
    const root = await app.sendMessage(workspace.id, channel.id, 'who owns the release?');
    await app.call('message.send', {
      workspaceId: workspace.id,
      replyToMessageId: root.id,
      body: 'I do',
    });

    // Same session, in a browser set to another time zone.
    const context = await browser.newContext({
      storageState: await page.context().storageState(),
      timezoneId,
    });
    const tab = await context.newPage();
    const problems: string[] = [];
    tab.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
    tab.on('console', (message) => {
      const text = message.text();
      if (message.type() === 'error' && /hydrat|did(n't| not) match|#418|#425/i.test(text)) {
        problems.push(`console: ${text.slice(0, 2000)}`);
      }
    });

    try {
      for (const path of [
        `/w/${slug}`,
        `/w/${slug}/c/${channel.id}`,
        `/w/${slug}/dms`,
        `/w/${slug}/inbox`,
        `/w/${slug}/threads`,
      ]) {
        await tab.goto(path);
        await tab.waitForLoadState('networkidle');
        // Long enough for the data behind the skeletons to arrive and render.
        await tab.waitForTimeout(1_500);
      }
      // A full load straight onto the channel, as after signing in.
      await tab.goto(`/w/${slug}/c/${channel.id}`);
      await expect(tab.getByText('who owns the release?')).toBeVisible();
      await tab.waitForTimeout(1_500);

      expect(problems, problems.join('\n\n')).toEqual([]);
    } finally {
      await context.close();
    }
  });
}
