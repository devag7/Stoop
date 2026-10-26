import { describe, expect, it } from 'vitest';

import { createEvent, topics } from './events.js';
import { MAX_EVENTS_PER_PUBLISH, createHttpBus } from './http-bus.js';
import { SIGNATURE_HEADER, signInternalRequest, verifyInternalRequest } from './internal-auth.js';

const SECRET = 'x'.repeat(48);
const WORKSPACE = '00000000-0000-4000-8000-0000000000ff';
const PROJECT = '11111111-1111-4111-8111-111111111111';

function event(n = 0) {
  return createEvent({
    workspaceId: WORKSPACE,
    topic: topics.project(WORKSPACE, PROJECT),
    type: 'workItem.updated',
    seq: n,
    payload: { n },
  });
}

function recorder(status = 200) {
  const calls: { url: string; body: string; signature: string | null }[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    calls.push({
      url: String(input),
      body: String(init?.body),
      signature: headers.get(SIGNATURE_HEADER),
    });
    return new Response(null, { status });
  };
  return { calls, fakeFetch };
}

describe('internal request signing', () => {
  const input = { method: 'POST', path: '/internal/publish', body: '{"a":1}' };

  it('verifies what it signed', async () => {
    const header = await signInternalRequest(SECRET, input);
    expect(await verifyInternalRequest(SECRET, header, input)).toBe(true);
  });

  it('binds the signature to the body, the path and the method', async () => {
    const header = await signInternalRequest(SECRET, input);
    expect(await verifyInternalRequest(SECRET, header, { ...input, body: '{"a":2}' })).toBe(false);
    expect(
      await verifyInternalRequest(SECRET, header, { ...input, path: '/internal/collab/save' }),
    ).toBe(false);
    expect(await verifyInternalRequest(SECRET, header, { ...input, method: 'PUT' })).toBe(false);
  });

  it('refuses another secret, a stale timestamp and junk headers', async () => {
    const now = Date.UTC(2026, 0, 1);
    const header = await signInternalRequest(SECRET, { ...input, now });
    expect(await verifyInternalRequest('y'.repeat(48), header, { ...input, now })).toBe(false);
    expect(await verifyInternalRequest(SECRET, header, { ...input, now: now + 301_000 })).toBe(
      false,
    );
    expect(await verifyInternalRequest(SECRET, header, { ...input, now: now + 299_000 })).toBe(
      true,
    );
    for (const junk of [null, '', 't=1', 'v1=00', 't=abc,v1=zz']) {
      expect(await verifyInternalRequest(SECRET, junk, input)).toBe(false);
    }
  });

  it('refuses to sign with a short secret', async () => {
    await expect(signInternalRequest('short', input)).rejects.toThrow(/32 characters/);
  });
});

describe('HTTP bus', () => {
  it('posts a signed batch the edge can verify', async () => {
    const { calls, fakeFetch } = recorder();
    const bus = createHttpBus({
      url: 'https://rt.example.com/internal/publish',
      secret: SECRET,
      fetch: fakeFetch,
    });
    await bus.publishMany([event(1), event(2)]);

    expect(calls).toHaveLength(1);
    const [call] = calls;
    if (!call) throw new Error('expected one publish');
    expect(JSON.parse(call.body).events).toHaveLength(2);
    expect(
      await verifyInternalRequest(SECRET, call.signature, {
        method: 'POST',
        path: '/internal/publish',
        body: call.body,
      }),
    ).toBe(true);
  });

  it('splits a bulk edit rather than sending one enormous request', async () => {
    const { calls, fakeFetch } = recorder();
    const bus = createHttpBus({
      url: 'https://rt.example.com/internal/publish',
      secret: SECRET,
      fetch: fakeFetch,
    });
    await bus.publishMany(Array.from({ length: MAX_EVENTS_PER_PUBLISH + 1 }, (_, i) => event(i)));
    expect(calls).toHaveLength(2);
  });

  it('sends nothing for an empty batch', async () => {
    const { calls, fakeFetch } = recorder();
    const bus = createHttpBus({
      url: 'https://rt.example.com/internal/publish',
      secret: SECRET,
      fetch: fakeFetch,
    });
    await bus.publishMany([]);
    expect(calls).toHaveLength(0);
  });

  it('reports a refusal so the caller can log it', async () => {
    const { fakeFetch } = recorder(401);
    const bus = createHttpBus({
      url: 'https://rt.example.com/internal/publish',
      secret: SECRET,
      fetch: fakeFetch,
    });
    await expect(bus.publish(event())).rejects.toThrow(/401/);
  });

  it('refuses to subscribe, loudly', async () => {
    const bus = createHttpBus({ url: 'https://rt.example.com/internal/publish', secret: SECRET });
    await expect(bus.subscribe(topics.workspace(WORKSPACE), () => {})).rejects.toThrow(
      /only publishes/,
    );
  });
});
