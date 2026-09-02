import { expect, test } from '../fixtures';

test('probe', async ({ page, app, signedIn, slug }) => {
  expect(signedIn.email).toBeTruthy();
  const workspace = await app.createFirstWorkspace(slug);
  const doc = await app.createDocument(workspace.id, 'Probe');

  const logs: string[] = [];
  page.on('console', (m) => logs.push(`console:${m.type()}:${m.text().slice(0, 200)}`));
  page.on('pageerror', (e) => logs.push(`pageerror:${e.message.slice(0, 200)}`));
  page.on('websocket', (ws) => {
    logs.push(`ws:${ws.url()}`);
    ws.on('socketerror', (e) => logs.push(`ws:error:${e}`));
    ws.on('close', () => logs.push('ws:close'));
  });

  await page.goto(`/w/${slug}/d/${doc.id}`);
  await page.waitForTimeout(3000);

  const roles = await page.evaluate(() =>
    [...document.querySelectorAll('[contenteditable], input')].map(
      (el) =>
        `${el.tagName}[ce=${el.getAttribute('contenteditable')}][aria=${el.getAttribute('aria-label')}]`,
    ),
  );
  logs.push(`elements:${JSON.stringify(roles)}`);

  const editor = page.locator('[contenteditable="true"]');
  logs.push(`editorCount:${await editor.count()}`);
  if ((await editor.count()) > 0) {
    await editor.first().click();
    await editor.first().pressSequentially('hello world');
    await page.waitForTimeout(500);
    logs.push(`editorText:${JSON.stringify(await editor.first().textContent())}`);
  }

  console.log(`PROBE ${JSON.stringify(logs, null, 1)}`);
});
