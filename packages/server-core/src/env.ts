import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

/**
 * Environment contract.
 *
 * Validated once at boot and never read from `process.env` again. A missing or
 * malformed variable stops the process immediately with a message naming the
 * variable and what it expects — rather than surfacing as `undefined` three
 * layers down, an hour into a deployment.
 *
 * The defaults here are what make the four-container install work with no
 * configuration. Changing one changes the out-of-the-box experience, so treat
 * them as part of the product. See docs/PROJECT.md §13.
 */

/** Compose passes an unset setting as an empty string; treat that as unset. */
const unsetIfEmpty = (value: unknown) => (value === '' ? undefined : value);

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

    // -- Core services -------------------------------------------------------
    //
    // Names here must match infra/docker-compose.yml and infra/.env.example
    // exactly. They are one contract with three copies, and a mismatch does not
    // fail loudly — the app silently falls back to a default and then cannot
    // authenticate against a service that is right there. The release workflow's
    // smoke test exists to catch precisely that.
    DATABASE_URL: z.string().url('DATABASE_URL must be a postgres:// connection string'),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(200).default(20),
    /**
     * `transaction` behind a transaction-mode pooler (Supabase's port 6543,
     * PgBouncer): no named prepared statements, which would be missing on the
     * next transaction's server connection. TLS comes from the URL
     * (`?sslmode=require`), not from here.
     */
    DATABASE_POOL_MODE: z.enum(['session', 'transaction']).default('session'),
    /**
     * Optional. Unset, the app keeps presence, huddle rosters and the live-update
     * fan-out in its own memory: right for the one process a self-hosted install
     * runs, wrong for several replicas, which must share a Valkey.
     */
    VALKEY_URL: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z.string().url().optional(),
    ),

    /**
     * ICE servers for huddles, as a JSON array of `RTCIceServer` objects.
     *
     * Empty by default, and that is the right default for the deployment this
     * product is for: on one LAN, or between two machines with ordinary NAT,
     * host and server-reflexive candidates found without help are enough.
     *
     * It is not enough behind symmetric NAT or a restrictive corporate firewall,
     * where a relay is the only path — so an operator sets this to their own STUN
     * and TURN servers:
     *
     *     STOOP_ICE_SERVERS='[{"urls":"stun:stun.example.com:3478"},
     *       {"urls":"turn:turn.example.com:3478","username":"u","credential":"p"}]'
     *
     * Deliberately not defaulted to a public STUN server. That would send every
     * self-hosted install's IP addresses to a third party by default, to fix a
     * case many installs do not have — which is exactly the kind of quiet egress
     * a self-hosted product exists to avoid. It is one setting away for anyone
     * who needs it, and the huddle UI says so when a connection fails.
     */
    STOOP_ICE_SERVERS: z
      .string()
      .default('[]')
      .transform((raw, ctx) => {
        try {
          const parsed: unknown = JSON.parse(raw);
          if (!Array.isArray(parsed)) throw new Error('not an array');
          return parsed as unknown[];
        } catch {
          ctx.addIssue({
            code: 'custom',
            message: 'STOOP_ICE_SERVERS must be a JSON array of RTCIceServer objects',
          });
          return z.NEVER;
        }
      }),

    // -- HTTP ----------------------------------------------------------------
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    HTTPS_PORT: z.coerce.number().int().min(1).max(65535).default(8443),
    HOST: z.string().default('0.0.0.0'),
    APP_URL: z.string().url().default('http://localhost:3000'),

    /**
     * Trust X-Forwarded-* headers.
     *
     * Off by default, and that default matters: when this is on, the client IP
     * is whatever the caller claims. Auth rate limiting keys on that IP, so
     * trusting it unconditionally would let an attacker spend an unlimited
     * number of password guesses by varying a header. Turn it on only when a
     * reverse proxy you control actually sets those headers.
     */
    TRUST_PROXY: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),

    /**
     * The app terminates its own TLS. A reverse proxy would be a fifth
     * container, and the four-container rule outranks the convenience.
     */
    TLS_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    TLS_CERT_FILE: z.string().default('/app/certs/server.crt'),
    TLS_KEY_FILE: z.string().default('/app/certs/server.key'),

    // -- Sign-in through Supabase Auth (GoTrue) -------------------------------
    //
    // One of two shapes. With neither, nobody can sign in: only API tokens
    // work (the release smoke test boots this way; index.ts says so at boot).
    //
    //   Self-hosted GoTrue: AUTH_JWT_SECRET and AUTH_INTERNAL_URL. Browsers
    //   reach GoTrue at APP_URL/auth/v1, which this server proxies to
    //   AUTH_INTERNAL_URL, and GoTrue must issue its tokens as APP_URL/auth/v1
    //   (GOTRUE_JWT_ISSUER) so they verify here.
    //
    //   Hosted Supabase: SUPABASE_URL and SUPABASE_SECRET_KEY. Browsers talk to
    //   the project directly; tokens are checked against its published keys.

    /** GoTrue's GOTRUE_JWT_SECRET, so sign-ins are checked here without a round trip. */
    AUTH_JWT_SECRET: z.preprocess(
      unsetIfEmpty,
      z.string().min(32, 'AUTH_JWT_SECRET must be at least 32 characters').optional(),
    ),
    /** Where this server reaches GoTrue, e.g. http://auth:9999. Never shown to browsers. */
    AUTH_INTERNAL_URL: z.preprocess(unsetIfEmpty, z.string().url().optional()),
    /** Hosted only: https://<ref>.supabase.co. */
    SUPABASE_URL: z.preprocess(unsetIfEmpty, z.string().url().optional()),
    /** Hosted only: the project's secret key, for account administration. */
    SUPABASE_SECRET_KEY: z.preprocess(unsetIfEmpty, z.string().min(1).optional()),

    /**
     * Attempts per minute, per source address, at the doors this server
     * guards itself: an API token, the first-owner setup link, an invitation.
     * (Password and link sign-ins are metered by the sign-in server.)
     *
     * Ten by default, which is right for one person guessing and wrong for
     * fifty people behind one office NAT: to this limiter they are one caller.
     * Raising it is an operator's decision, made knowingly.
     */
    AUTH_ATTEMPTS_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).optional(),

    /**
     * Wraps the per-workspace AI provider keys. Losing it makes every stored key
     * undecryptable, which is why backups include it and why it is never rotated
     * casually.
     */
    ENCRYPTION_MASTER_KEY: z
      .string()
      .min(32, 'ENCRYPTION_MASTER_KEY must be at least 32 characters'),

    /**
     * Whether this process runs scheduled agents.
     *
     * On by default, because a self-hoster who creates one expects it to run and
     * an agent that silently never fires is the worst failure this feature has.
     * Turned off in the end-to-end suite, where a timer firing mid-test would
     * make the run depend on wall-clock time and on a model provider.
     *
     * With several replicas it can stay on everywhere: the claim takes each agent
     * exactly once (migration 0002). Turning it off on all but one is a way to
     * keep model spend on a single machine, not a correctness requirement.
     */
    AGENT_SCHEDULER_ENABLED: z
      .string()
      .optional()
      .transform((value) => value !== 'false' && value !== '0'),

    /**
     * Whether this instance delivers reminders and sends scheduled messages.
     *
     * Separate from the agent scheduler on purpose: that one spends model money
     * and is switched off in the end-to-end suite, while this is a few cheap
     * queries and is exactly what "send at 9:00" needs to be running. Every replica
     * may run it — both claims take each row once (migration 0002).
     */
    DUE_JOBS_ENABLED: z
      .string()
      .optional()
      .transform((value) => value !== 'false' && value !== '0'),

    // -- Object storage ------------------------------------------------------
    // AWS-conventional names, matching what compose passes through from the
    // MinIO root credentials.
    S3_ENDPOINT: z.string().url().default('http://minio:9000'),
    S3_ACCESS_KEY_ID: z.string().min(1),
    S3_SECRET_ACCESS_KEY: z.string().min(1),
    S3_BUCKET: z.string().min(1).default('stoop'),
    S3_REGION: z.string().default('us-east-1'),
    /** MinIO needs path-style addressing; most hosted S3 does not. */
    S3_FORCE_PATH_STYLE: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),

    // -- Email (optional — the app runs without it) --------------------------
    //
    // One SMTP account for everything: compose hands the same settings to the
    // sign-in server, which sends confirmation and reset emails with them.
    // Without SMTP_HOST, sign-up is switched off (nobody could confirm an
    // address) and people join by invitation link.
    SMTP_HOST: z.preprocess(unsetIfEmpty, z.string().min(1).optional()),
    SMTP_PORT: z.preprocess(unsetIfEmpty, z.coerce.number().int().min(1).max(65535).optional()),
    SMTP_USER: z.preprocess(unsetIfEmpty, z.string().optional()),
    SMTP_PASSWORD: z.preprocess(unsetIfEmpty, z.string().optional()),
    /** The address mail comes from. Required with SMTP_HOST. */
    MAIL_FROM_ADDRESS: z.preprocess(unsetIfEmpty, z.string().email().optional()),
    MAIL_FROM_NAME: z.preprocess(unsetIfEmpty, z.string().min(1).default('Stoop')),

    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  })
  .superRefine((env, ctx) => {
    const selfHost = [env.AUTH_JWT_SECRET, env.AUTH_INTERNAL_URL];
    const hosted = [env.SUPABASE_URL, env.SUPABASE_SECRET_KEY];
    const some = (values: unknown[]) => values.some((value) => value !== undefined);
    const all = (values: unknown[]) => values.every((value) => value !== undefined);

    if (some(selfHost) && !all(selfHost)) {
      ctx.addIssue({
        code: 'custom',
        path: [env.AUTH_JWT_SECRET ? 'AUTH_INTERNAL_URL' : 'AUTH_JWT_SECRET'],
        message: 'AUTH_JWT_SECRET and AUTH_INTERNAL_URL are set together, or not at all',
      });
    }
    if (some(hosted) && !all(hosted)) {
      ctx.addIssue({
        code: 'custom',
        path: [env.SUPABASE_URL ? 'SUPABASE_SECRET_KEY' : 'SUPABASE_URL'],
        message: 'SUPABASE_URL and SUPABASE_SECRET_KEY are set together, or not at all',
      });
    }
    if (env.SMTP_HOST && !env.MAIL_FROM_ADDRESS) {
      ctx.addIssue({
        code: 'custom',
        path: ['MAIL_FROM_ADDRESS'],
        message: 'MAIL_FROM_ADDRESS is required when SMTP_HOST is set',
      });
    }
    if (some(selfHost) && some(hosted)) {
      ctx.addIssue({
        code: 'custom',
        path: ['SUPABASE_URL'],
        message:
          'Sign-in is either a self-hosted GoTrue (AUTH_*) or hosted Supabase (SUPABASE_*), not both',
      });
    }
  });

export type Env = z.infer<typeof schema>;

/** The schema, for tests. Everything else goes through `loadEnv`. */
export const envSchema = schema;

let cached: Env | undefined;

/**
 * Fill in anything missing from a `.env` at the repository root.
 *
 * Nothing else here loads one, so `pnpm dev` on a fresh checkout started the API
 * with no DATABASE_URL, no signing secret and no storage credentials — while the
 * values sat in `.env` a few lines away, unread. The error named the variables
 * and the file, which made it look like the file was wrong rather than ignored.
 *
 * `loadEnvFile` never overwrites a variable that is already set, and that is
 * what makes this safe in a container. The dev compose file bind-mounts the
 * whole repository, host `.env` included, but its own settings — a `postgres`
 * hostname rather than 127.0.0.1 — are already in the environment before this
 * runs, so they win. In production there is no `.env` to find at all.
 */
function fillFromEnvFile(): void {
  const load = (process as NodeJS.Process & { loadEnvFile?: (path: string) => void }).loadEnvFile;
  // Node 20.12 and newer. Older runtimes simply keep the previous behaviour.
  if (typeof load !== 'function') return;

  const here = dirname(fileURLToPath(import.meta.url));
  // `src/env.ts` and `dist/env.js` are both two directories below
  // packages/server-core, so the repository root is three up.
  const candidates = [resolve(here, '../../..', '.env'), resolve(process.cwd(), '.env')];

  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      load(candidate);
    } catch {
      // Unreadable or malformed. The schema below still reports precisely what
      // is missing, which is a better message than anything raised here.
    }
    return;
  }
}

/**
 * The environment is not valid. Thrown rather than exiting, because this
 * package also runs inside a serverless function, where `process.exit` takes
 * the whole instance down instead of failing one request with a message.
 * `apps/server/src/index.ts` prints it and exits, as it always did.
 */
export class EnvError extends Error {
  readonly issues: string;

  constructor(issues: string) {
    super(
      [
        '',
        'Stoop cannot start — the environment is not valid.',
        '',
        issues,
        '',
        'If you installed with infra/install.sh, these are generated for you in',
        '.env. If you are running by hand, copy infra/.env.example and fill in',
        'the values marked [SET ME].',
        '',
      ].join('\n'),
    );
    this.name = 'EnvError';
    this.issues = issues;
  }
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  if (cached) return cached;

  // Only when reading the real environment: a caller that passes its own object
  // is a test, and a test must not pick up whatever is in the developer's file.
  if (source === process.env) fillFromEnvFile();

  const parsed = schema.safeParse(source);

  if (!parsed.success) {
    throw new EnvError(
      parsed.error.issues
        .map((issue) => `  ${issue.path.join('.') || '(root)'}: ${issue.message}`)
        .join('\n'),
    );
  }

  cached = parsed.data;
  return cached;
}
