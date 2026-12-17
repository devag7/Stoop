import { afterEach, describe, expect, it, vi } from 'vitest';

import { SIGNATURE_HEADER, signedFetch } from './internal-auth.js';

const SECRET = 'x'.repeat(48);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('signedFetch', () => {
  it('leaves no timer running once the answer is in, so a Durable Object can sleep', async () => {
    const started: unknown[] = [];
    const stopped: unknown[] = [];
    const realSet = globalThis.setTimeout;
    const realClear = globalThis.clearTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      ...args: Parameters<typeof setTimeout>
    ) => {
      const handle = realSet(...args);
      started.push(handle);
      return handle;
    }) as typeof setTimeout);
    vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((
      handle: Parameters<typeof clearTimeout>[0],
    ) => {
      stopped.push(handle);
      realClear(handle);
    }) as typeof clearTimeout);

    let signature: string | null = null;
    const response = await signedFetch(
      SECRET,
      'https://app.example/api/internal/tick',
      { a: 1 },
      {
        timeoutMs: 290_000,
        fetch: async (_input, init) => {
          signature = new Headers(init?.headers).get(SIGNATURE_HEADER);
          return Response.json({ ok: true });
        },
      },
    );

    expect(await response.json()).toEqual({ ok: true });
    expect(signature).toBeTruthy();
    expect(started.length).toBeGreaterThan(0);
    expect(started.filter((handle) => !stopped.includes(handle))).toEqual([]);
  });

  it('still gives up when the app does not answer in time', async () => {
    const hanging: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    await expect(
      signedFetch(SECRET, 'https://app.example/x', {}, { timeoutMs: 20, fetch: hanging }),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
  });

  it('passes through an empty answer', async () => {
    const response = await signedFetch(
      SECRET,
      'https://app.example/x',
      {},
      {
        fetch: async () => new Response(null, { status: 204 }),
      },
    );
    expect(response.status).toBe(204);
    expect(response.ok).toBe(true);
  });
});
