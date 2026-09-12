/**
 * The better-auth instance.
 *
 * SprintWire owns its identity tables (see `@sprintwire/db` → schema/identity).
 * better-auth is pointed *at* them rather than allowed to generate its own, so
 * the physical names (plural tables, snake_case columns) and the SprintWire-only
 * columns stay under our migrations. Everything better-auth needs to know about
 * that mapping is declared here and nowhere else.
 *
 * Boot contract: the server must start with no OAuth environment set. A missing
 * provider is simply an unregistered provider — never a boot failure. A *half*
 * configured provider is a boot failure, because silently disabling sign-in that
 * an operator believes they enabled is worse than refusing to start.
 */

import { type Database, accounts, sessions, users, verifications } from '@sprintwire/db';
import { AppError, RATE_LIMITS } from '@sprintwire/shared';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { z } from 'zod';

/* -------------------------------------------------------------------------- */
/*  Tunables                                                                   */
/* -------------------------------------------------------------------------- */

/** How long a cookie session stays valid without being refreshed. */
export const SESSION_EXPIRY_SECONDS = 60 * 60 * 24 * 30;

/** How often an in-use session is written back with a new expiry. */
export const SESSION_UPDATE_AGE_SECONDS = 60 * 60 * 24;

/**
 * How long the signed session payload may be served from the cookie without a
 * database read. Short enough that a revoked session dies within a page load.
 */
export const SESSION_COOKIE_CACHE_SECONDS = 60;

/** Verification and password-reset links. One hour is the usual industry floor. */
export const VERIFICATION_TOKEN_TTL_SECONDS = 60 * 60;

/** Cookie name prefix. Kept explicit so an operator can recognise our cookies. */
export const COOKIE_PREFIX = 'sprintwire';

/** Paths whose attempts are metered by `RATE_LIMITS.authAttemptsPerMinute`. */
const RATE_LIMITED_AUTH_PATHS = [
  '/sign-in/email',
  '/sign-up/email',
  '/forget-password',
  '/reset-password',
  '/send-verification-email',
] as const;

/* -------------------------------------------------------------------------- */
/*  Environment                                                                */
/* -------------------------------------------------------------------------- */

/**
 * An optional secret that treats the empty string as absent.
 *
 * Compose passes optional variables through as `${VAR:-}`, which arrives as ""
 * rather than as nothing at all. Without this, an unset OAuth credential reads
 * as *present but invalid*, the half-configured check below fires, and the
 * server refuses to boot on a default install where nobody asked for OAuth in
 * the first place. Found by running the real installer; CI never caught it
 * because the smoke test does not set these variables at all.
 */
const optionalSecret = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().min(1).optional(),
);

export const authEnvSchema = z.object({
  /**
   * What every session cookie and verification token is signed with. 32
   * characters is the shortest value that is not trivially brute-forced; the
   * value itself is never echoed back — not in an error, not in a log line.
   */
  BETTER_AUTH_SECRET: z.string().min(32),
  BETTER_AUTH_URL: z.url().optional(),
  APP_URL: z.url().optional(),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  /**
   * Sign-in attempts allowed per minute, per source address.
   *
   * The default of 10 is anti-brute-force and is the right number for one
   * person guessing one password. It is the wrong number for a shared egress
   * address: fifty people in an office behind one NAT are one caller to this
   * limiter, and the sixth colleague to log in after lunch is refused for
   * something nobody did.
   *
   * So it is configurable, and raising it is a decision an operator makes
   * knowingly rather than a default that quietly punishes them. Raising it
   * weakens per-address brute-force protection and nothing else — better-auth
   * still requires a verified email and a correct password, and a stolen
   * password is not slowed by any value here.
   */
  AUTH_ATTEMPTS_PER_MINUTE: z.coerce
    .number()
    .int()
    .min(1)
    .max(10_000)
    .default(RATE_LIMITS.authAttemptsPerMinute),

  GITHUB_CLIENT_ID: optionalSecret,
  GITHUB_CLIENT_SECRET: optionalSecret,
  GOOGLE_CLIENT_ID: optionalSecret,
  GOOGLE_CLIENT_SECRET: optionalSecret,

  /**
   * Whether a stranger can create an account.
   *
   * Most self-hosted instances serve one team. Leaving this open is how an
   * internal tracker quietly collects sign-ups from the internet — so an
   * operator who sets it must actually be obeyed. Existing members are still
   * added by invitation regardless.
   */
  SIGNUP_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
});

export type AuthEnv = z.infer<typeof authEnvSchema>;

/** Raw environment shape, so callers need not hand us the whole `process.env`. */
export type AuthEnvSource = Record<string, string | undefined>;

/**
 * Parse and validate the auth environment.
 *
 * On failure this reports *which* variables are wrong and never their values —
 * an invalid `BETTER_AUTH_SECRET` is still a secret.
 */
export function readAuthEnv(source: AuthEnvSource): AuthEnv {
  const parsed = authEnvSchema.safeParse(source);
  if (parsed.success) return parsed.data;

  const names = Object.keys(parsed.error.flatten().fieldErrors).sort();
  throw new AppError(
    'VALIDATION_FAILED',
    `Authentication is not configured. Check these environment variables: ${names.join(', ')}.`,
    { details: { variables: names } },
  );
}

interface OAuthCredentials {
  clientId: string;
  clientSecret: string;
}

function readProvider(
  provider: 'github' | 'google',
  id: string | undefined,
  secret: string | undefined,
): OAuthCredentials | undefined {
  if (!id && !secret) return undefined;
  if (!id || !secret) {
    const upper = provider.toUpperCase();
    throw new AppError(
      'VALIDATION_FAILED',
      `${provider} sign-in is half configured. Set both ${upper}_CLIENT_ID and ${upper}_CLIENT_SECRET, or neither.`,
      { details: { provider } },
    );
  }
  return { clientId: id, clientSecret: secret };
}

/**
 * Build the social provider map from the environment.
 *
 * Absent credentials yield an empty map — the server boots, and the provider is
 * simply not offered.
 */
export function resolveSocialProviders(env: AuthEnv): {
  github?: OAuthCredentials;
  google?: OAuthCredentials;
} {
  const github = readProvider('github', env.GITHUB_CLIENT_ID, env.GITHUB_CLIENT_SECRET);
  const google = readProvider('google', env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET);

  return {
    ...(github ? { github } : {}),
    ...(google ? { google } : {}),
  };
}

/* -------------------------------------------------------------------------- */
/*  Instance                                                                   */
/* -------------------------------------------------------------------------- */

/** Delivery of a transactional email. Wired to Nodemailer by `apps/server`. */
export type SendAuthEmail = (message: {
  to: string;
  subject: string;
  /** Always a URL the recipient must visit. Never a credential. */
  url: string;
  token: string;
}) => Promise<void>;

export interface CreateAuthOptions {
  db: Database;
  /** Usually `process.env`. Passed in so tests and the MCP host can supply their own. */
  env: AuthEnvSource;
  /** Verification mail. Omitted in tests; sign-up then simply cannot be completed. */
  sendVerificationEmail?: SendAuthEmail;
  sendResetPassword?: SendAuthEmail;
  /**
   * Extra origins allowed to submit state-changing requests. `APP_URL` and
   * `BETTER_AUTH_URL` are trusted automatically.
   */
  trustedOrigins?: string[];
}

/**
 * Create the better-auth instance.
 *
 * One per process. `apps/server` owns the singleton; everything else receives it
 * as an argument, which is what keeps this package testable.
 */
export function createAuth(options: CreateAuthOptions) {
  const env = readAuthEnv(options.env);
  const isProduction = env.NODE_ENV === 'production';
  const socialProviders = resolveSocialProviders(env);
  const { sendVerificationEmail, sendResetPassword } = options;

  const trustedOrigins = [
    ...new Set(
      [env.APP_URL, env.BETTER_AUTH_URL, ...(options.trustedOrigins ?? [])].filter(
        (origin): origin is string => Boolean(origin),
      ),
    ),
  ];

  return betterAuth({
    appName: 'SprintWire',
    secret: env.BETTER_AUTH_SECRET,
    /*
      `APP_URL` is the documented "origin users type into a browser", so when
      `BETTER_AUTH_URL` is absent it is the answer rather than a missing value.
      Without either, better-auth derives an origin from each incoming request
      and warns that callbacks and redirects may not survive it.
    */
    ...((env.BETTER_AUTH_URL ?? env.APP_URL)
      ? { baseURL: (env.BETTER_AUTH_URL ?? env.APP_URL) as string }
      : {}),

    database: drizzleAdapter(options.db, {
      provider: 'pg',
      // Our tables are `users`/`sessions`/`accounts`/`verifications`; the
      // adapter resolves better-auth's singular model names against these keys.
      usePlural: true,
      schema: { users, sessions, accounts, verifications },
    }),

    emailAndPassword: {
      enabled: true,
      // Honours SIGNUP_ENABLED. Sign-in and invitation acceptance keep working
      // when this is off; only self-service account creation is closed.
      disableSignUp: !env.SIGNUP_ENABLED,
      // A session is never issued to an unverified address. This is the whole
      // point of turning verification on, so it is not configurable per-deploy.
      requireEmailVerification: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      ...(sendResetPassword
        ? {
            sendResetPassword: async ({
              user,
              url,
              token,
            }: { user: { email: string }; url: string; token: string }) => {
              await sendResetPassword({
                to: user.email,
                subject: 'Reset your SprintWire password',
                url,
                token,
              });
            },
          }
        : {}),
    },

    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      expiresIn: VERIFICATION_TOKEN_TTL_SECONDS,
      ...(sendVerificationEmail
        ? {
            sendVerificationEmail: async ({
              user,
              url,
              token,
            }: { user: { email: string }; url: string; token: string }) => {
              await sendVerificationEmail({
                to: user.email,
                subject: 'Verify your SprintWire email',
                url,
                token,
              });
            },
          }
        : {}),
    },

    socialProviders,

    session: {
      expiresIn: SESSION_EXPIRY_SECONDS,
      updateAge: SESSION_UPDATE_AGE_SECONDS,
      cookieCache: { enabled: true, maxAge: SESSION_COOKIE_CACHE_SECONDS },
      additionalFields: {
        /**
         * The workspace this session currently has in focus. Written by the
         * workspace switcher, never by the sign-in body — hence `input: false`.
         */
        activeWorkspaceId: { type: 'string', required: false, input: false },
      },
    },

    user: {
      additionalFields: {
        displayName: { type: 'string', required: false },
        timezone: { type: 'string', required: false, defaultValue: 'UTC' },
        locale: { type: 'string', required: false, defaultValue: 'en' },
        // Server-assigned only. A sign-up body must never be able to mint a bot
        // account, or to backdate presence.
        isBot: { type: 'boolean', required: false, input: false, defaultValue: false },
        lastSeenAt: { type: 'date', required: false, input: false },
        preferences: { type: 'json', required: false, input: false },
      },
    },

    // CSRF stays on: `disableCSRFCheck` is deliberately not set. Origin checking
    // is what makes the SameSite=Lax cookie safe for cross-site POSTs.
    trustedOrigins,

    rateLimit: {
      // Metering is on in every environment, not only production — a dev who
      // never sees the limiter is a dev who ships a route that trips it.
      enabled: true,
      window: 60,
      max: RATE_LIMITS.apiPerMinute,
      customRules: Object.fromEntries(
        RATE_LIMITED_AUTH_PATHS.map((path) => [
          path,
          { window: 60, max: env.AUTH_ATTEMPTS_PER_MINUTE },
        ]),
      ),
    },

    advanced: {
      cookiePrefix: COOKIE_PREFIX,
      // Self-hosters run plain HTTP on a LAN often enough that forcing `secure`
      // everywhere would break them; production is where it is non-negotiable.
      useSecureCookies: isProduction,
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: 'lax',
        secure: isProduction,
        path: '/',
      },
      database: {
        // `id` is `uuid primary key default gen_random_uuid()`; let Postgres win.
        generateId: false,
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
