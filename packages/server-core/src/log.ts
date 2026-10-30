/**
 * What the background jobs, the scheduler and the HTTP handlers write to.
 *
 * The four calls they actually make, in pino's argument order, so a Fastify
 * logger fits on self-host and a plain pino instance fits on Vercel. Typed here
 * rather than as `FastifyBaseLogger` because nothing in this package may know
 * which framework is serving it.
 */
export interface Log {
  info(details: Record<string, unknown>, message?: string): void;
  warn(details: Record<string, unknown>, message?: string): void;
  error(details: Record<string, unknown>, message?: string): void;
  debug?(details: Record<string, unknown>, message?: string): void;
}

/**
 * What must never reach the log. Redaction is cheaper than an incident.
 *
 * Two of these are latent rather than live: nothing currently logs a provider
 * credential or a sealed row. They are here because the first person to add a
 * diagnostic near the AI path would otherwise print a plaintext API key, and
 * that is a decision nobody would be making on purpose.
 *
 * `*.credential` rather than `*.key`, deliberately. The plaintext provider key
 * is reached as `credential.key` (`ResolvedProviderKey`), while `key` on its
 * own is also an object-storage key or an idempotency key — the very things a
 * log line needs to find the request it describes. Censoring the container
 * keeps the credential out without blinding the log.
 *
 * `log.test.ts` pins this list to those field names, so renaming the
 * field or trimming an entry fails rather than quietly widening what prints.
 */
export const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.token',
  '*.apiKey',
  '*.credential',
  '*.secret',
  '*.ciphertext',
] as const;
