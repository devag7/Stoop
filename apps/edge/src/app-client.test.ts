import { SIGNATURE_HEADER, verifyInternalRequest } from '@stoop/realtime';
import { describe, expect, it } from 'vitest';

import { createAppClient } from './app-client.js';

const SECRET = 'x'.repeat(40);

/** A fetch that records what the edge sent and answers a tick. */
function recorder() {
  const sent: Array<{ url: string; headers: Headers; body: string }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    sent.push({ url, headers: new Headers(init.headers), body: String(init.body) });
    return new Response(JSON.stringify({ nextDueAt: null, more: false }), { status: 200 });
  }) as unknown as typeof fetch;
  return { sent, fetchImpl };
}

describe('the edge calling the app', () => {
  it('passes Vercel’s login with the bypass secret, and still signs the call', async () => {
    const { sent, fetchImpl } = recorder();
    const app = createAppClient(
      { apiOrigin: 'https://stoop.example', secret: SECRET, bypass: 'bypass-secret' },
      fetchImpl,
    );
    await app.tick();

    const [call] = sent;
    expect(call?.headers.get('x-vercel-protection-bypass')).toBe('bypass-secret');
    expect(
      await verifyInternalRequest(SECRET, call?.headers.get(SIGNATURE_HEADER) ?? null, {
        method: 'POST',
        path: '/api/internal/tick',
        body: call?.body ?? '',
      }),
    ).toBe(true);
  });

  it('sends no bypass header once the app is public', async () => {
    const { sent, fetchImpl } = recorder();
    await createAppClient({ apiOrigin: 'https://stoop.example', secret: SECRET }, fetchImpl).tick();
    expect(sent[0]?.headers.has('x-vercel-protection-bypass')).toBe(false);
  });

  it('signs the daily keep-awake call to its own path', async () => {
    const { sent, fetchImpl } = recorder();
    await createAppClient(
      { apiOrigin: 'https://stoop.example', secret: SECRET },
      fetchImpl,
    ).keepAwake();
    const call = sent[0];
    expect(new URL(call?.url ?? '').pathname).toBe('/api/internal/keep-awake');
    expect(
      await verifyInternalRequest(SECRET, call?.headers.get(SIGNATURE_HEADER) ?? null, {
        method: 'POST',
        path: '/api/internal/keep-awake',
        body: call?.body ?? '',
      }),
    ).toBe(true);
  });
});
