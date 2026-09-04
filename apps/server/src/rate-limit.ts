import type { RateLimiter } from '@sprintwire/api';
import type Redis from 'ioredis';

/**
 * Where the counters live.
 *
 * Two implementations and one interface, because the right answer depends on
 * something the procedure layer must not know about: whether this instance has
 * a Valkey, and whether it is the only replica.
 *
 * The Valkey one is correct across replicas — three app containers share one
 * budget, which is what a limit is supposed to mean. The in-memory one is a
 * fallback for an instance whose Valkey has not come up yet, and it is honest
 * about being one: N replicas give a caller N times the limit. That is a real
 * weakening, and it is still better than the alternative, which is no limit at
 * all while Valkey starts.
 *
 * Both are fixed-window: `INCR` on a key that expires. A sliding window needs a
 * sorted set per caller and trims it on every request, and the failure it
 * prevents — up to twice the limit across two adjacent windows — is not worth
 * that at 600 requests a minute.
 */

/**
 * Counts in Valkey, so replicas share a budget.
 *
 * `INCR` returns the new value, and a value of 1 means this call created the
 * key — which is the only moment the expiry may be set. Setting it on every
 * call would slide the window forward with each request and make the limit
 * unreachable: a caller at exactly the limit would refresh their own window
 * forever.
 */
export function createValkeyRateLimiter(commands: Redis): RateLimiter {
  return {
    async check(key, limit, windowSeconds) {
      const namespaced = `sw:rl:${key}`;

      try {
        const count = await commands.incr(namespaced);
        if (count === 1) await commands.expire(namespaced, windowSeconds);
        if (count <= limit) return { allowed: true, retryAfter: 0 };

        const ttl = await commands.ttl(namespaced);
        return { allowed: false, retryAfter: Math.max(1, ttl) };
      } catch {
        // Valkey went away mid-request. Allowing the call is the deliberate
        // choice: a rate limiter that fails closed turns a cache outage into a
        // total outage, and the thing being protected here is cost and load,
        // not access. Authorization is never on this path.
        return { allowed: true, retryAfter: 0 };
      }
    },
  };
}

/** One process, one map. See the note above about what that costs. */
export function createMemoryRateLimiter(): RateLimiter {
  const windows = new Map<string, { count: number; resetAt: number }>();

  return {
    async check(key, limit, windowSeconds) {
      const now = Date.now();
      const existing = windows.get(key);

      if (!existing || existing.resetAt <= now) {
        // Swept opportunistically rather than on a timer. A timer would keep
        // the event loop alive and would be a second thing to shut down; the
        // map only grows while callers are active, and every entry is replaced
        // or dropped the next time that caller appears.
        if (windows.size > 10_000) {
          for (const [candidate, window] of windows) {
            if (window.resetAt <= now) windows.delete(candidate);
          }
        }
        windows.set(key, { count: 1, resetAt: now + windowSeconds * 1000 });
        return { allowed: true, retryAfter: 0 };
      }

      existing.count += 1;
      if (existing.count <= limit) return { allowed: true, retryAfter: 0 };

      return {
        allowed: false,
        retryAfter: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
      };
    },
  };
}
