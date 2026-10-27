import { describe, expect, it, vi } from 'vitest';

import { createMemoryRateLimiter, createValkeyRateLimiter } from './rate-limit.js';

/**
 * Rate limiting.
 *
 * `RATE_LIMITS` has carried four buckets since Phase 1 and only the auth one
 * was ever read, so `ai.complete` — which spends a workspace's money on every
 * call — was unthrottled for anyone holding `ai:use`. These check the two
 * behaviours that make a limiter worth having rather than merely present: that
 * it refuses past the limit, and that it recovers.
 */

describe('the in-memory limiter', () => {
  it('allows up to the limit and refuses after it', async () => {
    const limiter = createMemoryRateLimiter();

    for (let call = 0; call < 3; call += 1) {
      expect((await limiter.check('a', 3, 60)).allowed).toBe(true);
    }

    const refused = await limiter.check('a', 3, 60);
    expect(refused.allowed).toBe(false);
    // A number the caller can act on, not "try later".
    expect(refused.retryAfter).toBeGreaterThan(0);
    expect(refused.retryAfter).toBeLessThanOrEqual(60);
  });

  it('gives each caller their own budget', async () => {
    // Keyed by the person, so one heavy user cannot lock out their colleagues —
    // and two people behind one office address are not one caller.
    const limiter = createMemoryRateLimiter();

    await limiter.check('ai:ada', 1, 60);
    expect((await limiter.check('ai:ada', 1, 60)).allowed).toBe(false);
    expect((await limiter.check('ai:grace', 1, 60)).allowed).toBe(true);
  });

  it('lets the caller back in once the window has passed', async () => {
    // The property that makes it a limit rather than a ban.
    vi.useFakeTimers();
    try {
      const limiter = createMemoryRateLimiter();
      await limiter.check('a', 1, 60);
      expect((await limiter.check('a', 1, 60)).allowed).toBe(false);

      vi.advanceTimersByTime(61_000);
      expect((await limiter.check('a', 1, 60)).allowed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the Valkey limiter', () => {
  function fakeRedis(
    behaviour: { incr?: () => Promise<number>; ttl?: () => Promise<number> } = {},
  ) {
    const calls: string[] = [];
    return {
      calls,
      client: {
        incr: async (key: string) => {
          calls.push(`incr ${key}`);
          return behaviour.incr ? behaviour.incr() : 1;
        },
        expire: async (key: string, seconds: number) => {
          calls.push(`expire ${key} ${seconds}`);
          return 1;
        },
        ttl: async () => (behaviour.ttl ? behaviour.ttl() : 30),
      } as never,
    };
  }

  it('sets the expiry only on the call that created the key', async () => {
    // Setting it every time slides the window forward with each request, and a
    // caller sitting exactly at the limit would refresh their own window
    // forever — a limit that can never be reached.
    const first = fakeRedis({ incr: async () => 1 });
    await createValkeyRateLimiter(first.client).check('a', 5, 60);
    expect(first.calls).toContain('expire stp:rl:a 60');

    const later = fakeRedis({ incr: async () => 2 });
    await createValkeyRateLimiter(later.client).check('a', 5, 60);
    expect(later.calls.some((call) => call.startsWith('expire'))).toBe(false);
  });

  it('reports the key’s own remaining time when it refuses', async () => {
    const redis = fakeRedis({ incr: async () => 9, ttl: async () => 42 });
    const result = await createValkeyRateLimiter(redis.client).check('a', 5, 60);

    expect(result).toEqual({ allowed: false, retryAfter: 42 });
  });

  it('lets the call through when Valkey is unreachable', async () => {
    // Deliberate. A limiter that failed closed would turn a cache outage into a
    // total outage, and what it protects is cost and load — authorization is
    // never on this path.
    const redis = {
      incr: async () => {
        throw new Error('ECONNREFUSED');
      },
    } as never;

    expect(await createValkeyRateLimiter(redis).check('a', 1, 60)).toEqual({
      allowed: true,
      retryAfter: 0,
    });
  });

  it('namespaces its keys, so it cannot collide with anything else in Valkey', async () => {
    const redis = fakeRedis();
    await createValkeyRateLimiter(redis.client).check('ai:ada', 5, 60);
    expect(redis.calls[0]).toBe('incr stp:rl:ai:ada');
  });
});
