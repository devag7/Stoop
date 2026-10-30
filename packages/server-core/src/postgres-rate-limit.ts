import type { RateLimiter } from '@stoop/api';
import type { AttemptLimiter } from '@stoop/auth';
import { type Database, sql } from '@stoop/db';

/**
 * Counts in Postgres, so every instance of a serverless deployment shares one
 * budget (migration `0007_shared_rate_limits`).
 *
 * The hosted app has no Valkey, and a counter in one function instance's
 * memory is a counter the next request, on another instance, never sees. One
 * upsert per call serialises callers on the key's row, so twenty concurrent
 * calls at a limit of ten allow exactly ten.
 *
 * Fails open, like the Valkey limiter: a limiter that fails closed turns a
 * database hiccup into a total outage, and what it protects is cost and load,
 * not access. Authorization is never on this path.
 */
export function createPostgresRateLimiter(db: Database): RateLimiter {
  return {
    async check(key, limit, windowSeconds) {
      try {
        const [row] = await db.execute<{ allowed: boolean; retry_after: number }>(
          sql`select allowed, retry_after from public.stoop_rate_limit_hit(${key}, ${limit}, ${windowSeconds})`,
        );
        if (!row) return { allowed: true, retryAfter: 0 };
        return { allowed: row.allowed, retryAfter: Number(row.retry_after) };
      } catch {
        return { allowed: true, retryAfter: 0 };
      }
    },
  };
}

/**
 * Some limits in this instance's memory, the rest shared.
 *
 * The limiter runs for every procedure in a batch, and a page load is a batch
 * of several. Sending the general `api:` budget (600 a minute) through
 * Postgres would add a write per procedure for a limit that only guards load,
 * which one instance's memory still bounds. The buckets that guard money and
 * guessing (`ai:`, `auth:`, `import:`) must hold across instances, so those
 * go to the shared limiter.
 */
export function createTieredRateLimiter(options: {
  local: RateLimiter;
  shared: RateLimiter;
  sharedPrefixes?: readonly string[];
}): RateLimiter {
  const prefixes = options.sharedPrefixes ?? ['ai:', 'auth:', 'import:'];
  return {
    check(key, limit, windowSeconds) {
      const limiter = prefixes.some((prefix) => key.startsWith(prefix))
        ? options.shared
        : options.local;
      return limiter.check(key, limit, windowSeconds);
    },
  };
}

/**
 * Credential-guess limits (API tokens, invitations, the setup link) on top of
 * a `RateLimiter`, so the hosted app counts them in Postgres across instances.
 * Keys are namespaced under `auth:` so a tiered limiter sends them to the
 * shared store.
 */
export function attemptLimiterFrom(
  limits: RateLimiter,
  max: number,
  windowSeconds = 60,
): AttemptLimiter {
  return {
    check: (key) => limits.check(`auth:${key}`, max, windowSeconds),
  };
}
