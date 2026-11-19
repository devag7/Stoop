import {
  type SupabaseCookieReader,
  createSupabaseVerifier,
  supabaseCookieReader,
} from '@stoop/auth';
import { type GoTrueAdmin, createGoTrueAdmin, serviceRoleToken } from '@stoop/db';

import type { Env } from './env.js';

/**
 * Sign-in through Supabase Auth (GoTrue): which kind, and the parts of it this
 * app runs. The routes that serve it are in `apps/server/src/sign-in.ts`
 * (self-host) and the hosted route handler.
 *
 * Two shapes, chosen by the environment (see `env.ts`):
 *
 *   - self-hosted: GoTrue runs beside the app. Browsers reach it at
 *     `APP_URL/auth/v1`, which this server proxies, so the install keeps one
 *     public address and one TLS certificate. Tokens are HS256 under a secret
 *     the two share.
 *   - hosted: Supabase's own project. Browsers talk to it directly, and tokens
 *     are checked against the project's published keys.
 *
 * Neither: nobody can sign in, and only API tokens work. `index.ts` warns at
 * boot.
 */

export type SignIn =
  | {
      kind: 'self-host';
      /** GoTrue's own address, for the proxy and account administration. */
      internalUrl: string;
      jwtSecret: string;
      readCookie: SupabaseCookieReader;
      /** Account administration (invitations, the seed): never exposed to browsers. */
      admin: GoTrueAdmin;
    }
  | {
      kind: 'hosted';
      url: string;
      secretKey: string;
      readCookie: SupabaseCookieReader;
      admin: GoTrueAdmin;
    };

export function signInFromEnv(env: Env): SignIn | null {
  if (env.AUTH_JWT_SECRET && env.AUTH_INTERNAL_URL) {
    const jwtSecret = env.AUTH_JWT_SECRET;
    return {
      kind: 'self-host',
      internalUrl: env.AUTH_INTERNAL_URL,
      jwtSecret: env.AUTH_JWT_SECRET,
      // GoTrue issues tokens as APP_URL/auth/v1 (GOTRUE_JWT_ISSUER), which is
      // where browsers reach it through the proxy below.
      readCookie: supabaseCookieReader(
        createSupabaseVerifier({ supabaseUrl: env.APP_URL, jwtSecret: env.AUTH_JWT_SECRET }),
      ),
      admin: createGoTrueAdmin({
        url: env.AUTH_INTERNAL_URL,
        token: () => serviceRoleToken(jwtSecret),
      }),
    };
  }
  if (env.SUPABASE_URL && env.SUPABASE_SECRET_KEY) {
    const secretKey = env.SUPABASE_SECRET_KEY;
    return {
      kind: 'hosted',
      url: env.SUPABASE_URL,
      secretKey: env.SUPABASE_SECRET_KEY,
      readCookie: supabaseCookieReader(createSupabaseVerifier({ supabaseUrl: env.SUPABASE_URL })),
      // Supabase's gateway takes the secret key as both apikey and bearer.
      admin: createGoTrueAdmin({
        url: `${env.SUPABASE_URL.replace(/\/+$/, '')}/auth/v1`,
        token: () => secretKey,
        apikey: secretKey,
      }),
    };
  }
  return null;
}

/** What the sign-in screens may offer. Public: it says nothing about any account. */
export interface SignInOptions {
  /**
   * Whether the sign-in server can send email: sign-in links, password resets
   * and address changes. Self-hosted, that is exactly when SMTP is set up,
   * which is when `infra/auth/entrypoint.sh` gives GoTrue a mail server too.
   * Hosted Supabase always can.
   */
  email: boolean;
}

export function signInOptions(signIn: SignIn | null, smtpConfigured: boolean): SignInOptions {
  if (signIn?.kind === 'hosted') return { email: true };
  return { email: signIn?.kind === 'self-host' && smtpConfigured };
}
