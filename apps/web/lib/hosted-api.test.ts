import { describe, expect, it } from 'vitest';

import { hostedApiHandler } from './hosted-api';

const request = () => new Request('https://stoop.test/api/health');
const quiet = { error: () => undefined, warn: () => undefined };

describe('the hosted API route', () => {
  it('is inert on a self-hosted install, and never loads the server', async () => {
    let loaded = false;
    const handle = hostedApiHandler({
      env: {},
      log: quiet,
      load: async () => {
        loaded = true;
        throw new Error('must not load');
      },
    });
    expect((await handle(request())).status).toBe(404);
    expect(loaded).toBe(false);
  });

  it('builds the server once and hands it every request', async () => {
    let built = 0;
    const handle = hostedApiHandler({
      env: { STOOP_HOSTED: 'true' },
      log: quiet,
      load: async () =>
        ({
          loadHostedEnv: () => ({}),
          createHostedApp: () => {
            built += 1;
            return { handle: async () => new Response('served') };
          },
        }) as never,
    });
    expect(await (await handle(request())).text()).toBe('served');
    expect(await (await handle(request())).text()).toBe('served');
    expect(built).toBe(1);
  });

  it('answers 500 without echoing settings when they are wrong, and says why once', async () => {
    const logged: unknown[] = [];
    const handle = hostedApiHandler({
      env: { STOOP_HOSTED: 'true', EDGE_INTERNAL_KEY: 'short-and-secret' },
      log: { error: (message: unknown) => logged.push(message), warn: () => undefined },
      load: async () =>
        ({
          loadHostedEnv: () => {
            throw new Error('EDGE_INTERNAL_KEY: must be at least 32 characters');
          },
          createHostedApp: () => ({}),
        }) as never,
    });
    const first = await handle(request());
    expect(first.status).toBe(500);
    expect(await first.text()).not.toContain('short-and-secret');
    expect((await handle(request())).status).toBe(500);
    expect(logged).toEqual(['EDGE_INTERNAL_KEY: must be at least 32 characters']);
  });
});
