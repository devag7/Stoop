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

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  // -- Core services -------------------------------------------------------
  DATABASE_URL: z.string().url('DATABASE_URL must be a postgres:// connection string'),
  VALKEY_URL: z.string().url().default('redis://valkey:6379'),

  // -- HTTP ----------------------------------------------------------------
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HTTPS_PORT: z.coerce.number().int().min(1).max(65535).default(8443),
  HOST: z.string().default('0.0.0.0'),
  APP_URL: z.string().url().default('http://localhost:3000'),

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

  // -- Auth ----------------------------------------------------------------
  BETTER_AUTH_SECRET: z.string().min(32, 'BETTER_AUTH_SECRET must be at least 32 characters'),
  BETTER_AUTH_URL: z.string().url().optional(),

  /**
   * Wraps the per-workspace AI provider keys. Losing it makes every stored key
   * undecryptable, which is why backups include it and why it is never rotated
   * casually.
   */
  ENCRYPTION_MASTER_KEY: z.string().min(32, 'ENCRYPTION_MASTER_KEY must be at least 32 characters'),

  // -- Object storage ------------------------------------------------------
  S3_ENDPOINT: z.string().url().default('http://minio:9000'),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  S3_BUCKET: z.string().min(1).default('sprintwire'),
  S3_REGION: z.string().default('us-east-1'),
  /** MinIO needs path-style addressing; most hosted S3 does not. */
  S3_FORCE_PATH_STYLE: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),

  // -- Email (optional — the app runs without it) --------------------------
  SMTP_URL: z.string().optional(),
  EMAIL_FROM: z.string().email().optional(),

  // -- OAuth (all optional — the server must boot with none of them set) ---
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),

  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  if (cached) return cached;

  const parsed = schema.safeParse(source);

  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `  ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');

    // Written for whoever is staring at a container that will not start.
    console.error(
      [
        '',
        'SprintWire cannot start — the environment is not valid.',
        '',
        issues,
        '',
        'If you installed with infra/install.sh, these are generated for you in',
        '.env. If you are running by hand, copy infra/.env.example and fill in',
        'the values marked [SET ME].',
        '',
      ].join('\n'),
    );
    process.exit(1);
  }

  cached = parsed.data;
  return cached;
}
