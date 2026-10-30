import { describe, expect, it, vi } from 'vitest';

import { createMemoryRateLimiter } from './rate-limit.js';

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
