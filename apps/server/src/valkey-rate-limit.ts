import type { RateLimiter } from '@stoop/api';
import type Redis from 'ioredis';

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
      const namespaced = `stp:rl:${key}`;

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
