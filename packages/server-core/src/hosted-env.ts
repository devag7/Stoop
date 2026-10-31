import { z } from 'zod';

import { type Env, EnvError, envSchema } from './env.js';

/**
 * The hosted edition's settings: everything self-host reads, plus the edge.
 *
 * Hosted runs as many short-lived serverless instances, with live updates,
 * document rooms and timers on the Cloudflare Worker and sign-in on Supabase.
 * So on top of the shared contract (`env.ts`) it needs where the Worker is, the
 * key both sides sign their calls with, and the key tickets are signed with,
 * and it refuses the settings that only make sense for a self-hosted GoTrue.
 *
 * Kept apart from `envSchema` so a self-hosted install never sees, or is asked
 * for, any of it.
 */

const unsetIfEmpty = (value: unknown) => (value === '' ? undefined : value);

const hostedSchema = z.object({
  STOOP_HOSTED: z.literal('true', {
    message: 'STOOP_HOSTED must be "true" for the hosted edition',
  }),
  /** The Worker's own address, e.g. https://stoop-rt.devshipit.com. */
  EDGE_URL: z.preprocess(
    unsetIfEmpty,
    z.string().url("EDGE_URL must be the edge Worker's https:// address"),
  ),
  /** Shared with the Worker; signs every call between the two. */
  EDGE_INTERNAL_KEY: z.preprocess(
    unsetIfEmpty,
    z.string().min(32, 'EDGE_INTERNAL_KEY must be at least 32 characters'),
  ),
  /** base64url PKCS#8 Ed25519 key from `pnpm --filter @stoop/edge keys`. */
  EDGE_TICKET_PRIVATE_KEY: z.preprocess(
    unsetIfEmpty,
    z.string().min(1, 'EDGE_TICKET_PRIVATE_KEY is required'),
  ),
});

export type HostedEnv = Env & z.infer<typeof hostedSchema>;

/** Few connections per instance: there are many instances, and one pooler. */
const HOSTED_POOL_MAX = 3;

/**
 * Read and check the hosted settings. Throws `EnvError` naming every problem,
 * never `process.exit`: a serverless instance fails its requests with a
 * message rather than vanishing.
 *
 * `warn` hears about choices that work but are probably mistakes.
 */
export function loadHostedEnv(
  source: Record<string, string | undefined>,
  warn: (message: string) => void = () => {},
): HostedEnv {
  const base = envSchema.safeParse({
    // The self-host default suits one process with its own Postgres, not
    // dozens of instances sharing a pooler.
    DATABASE_POOL_MAX: String(HOSTED_POOL_MAX),
    ...definedOnly(source),
  });
  const hosted = hostedSchema.safeParse(source);

  const issues: string[] = [];
  const add = (path: string, message: string) => issues.push(`  ${path}: ${message}`);

  if (!base.success) {
    for (const issue of base.error.issues) add(issue.path.join('.') || '(root)', issue.message);
  }
  if (!hosted.success) {
    for (const issue of hosted.error.issues) add(issue.path.join('.') || '(root)', issue.message);
  }
  if (!source.SUPABASE_URL || !source.SUPABASE_SECRET_KEY) {
    add(
      'SUPABASE_URL',
      'the hosted edition signs people in with Supabase: set SUPABASE_URL and SUPABASE_SECRET_KEY',
    );
  }
  if (source.AUTH_JWT_SECRET || source.AUTH_INTERNAL_URL) {
    add('AUTH_JWT_SECRET', 'is for a self-hosted sign-in server; the hosted edition uses Supabase');
  }
  if (!source.S3_ENDPOINT) {
    add(
      'S3_ENDPOINT',
      'the hosted edition has no MinIO next to it: set the R2 (or other S3) endpoint',
    );
  }

  if (issues.length > 0 || !base.success || !hosted.success) {
    throw new EnvError(issues.join('\n'));
  }

  if (base.data.DATABASE_POOL_MODE !== 'transaction') {
    warn(
      'DATABASE_POOL_MODE is not "transaction". Behind Supabase\'s transaction pooler (port 6543) prepared statements fail; set it unless DATABASE_URL is a direct or session connection.',
    );
  }

  return { ...base.data, ...hosted.data };
}

/** Drops unset entries, so a default above is not overwritten by `undefined`. */
function definedOnly(source: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}
