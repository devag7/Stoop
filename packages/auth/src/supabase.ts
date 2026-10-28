/**
 * Supabase Auth sessions, read and verified on the server.
 *
 * Supabase Auth (GoTrue) owns sign-up, sign-in, magic links, password resets
 * and OAuth — hosted on Supabase, or as one container in the self-hosted
 * edition. The browser keeps the session in cookies written by
 * `@supabase/ssr`; the server reads the access token out of them and verifies
 * it **locally**, so resolving who is calling costs no network round trip:
 *
 *   - hosted: against the project's published signing keys (JWKS, asymmetric),
 *     fetched once and cached;
 *   - self-host: against GoTrue's shared HS256 secret.
 *
 * Only a signed-in user's token is accepted. Supabase's `anon` and
 * `service_role` keys are JWTs too, signed by the same project — accepting
 * them here would let anyone holding the public anon key act as "someone".
 */

import { combineChunks, parseCookieHeader, stringFromBase64URL } from '@supabase/ssr';
import { type JWTVerifyGetKey, createRemoteJWKSet, jwtVerify } from 'jose';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE64_PREFIX = 'base64-';

export interface SupabaseClaims {
  userId: string;
  /** Supabase's session id: the ticket `sid`, and how a revoked sign-in is noticed. */
  sessionId: string;
  email: string | null;
}

/**
 * The session cookie's name, for every install.
 *
 * supabase-js derives a name from the project URL (`sb-<ref>-auth-token`),
 * which would differ between a self-hosted install, each hosted environment
 * and a developer's laptop. The web client sets this name explicitly
 * (`cookieOptions.name`), so the server never has to work it out, and the
 * privacy page can list one cookie.
 */
export const STOOP_AUTH_COOKIE = 'sb-stoop-auth-token';

/**
 * The access token from `@supabase/ssr`'s cookies, if there is one.
 *
 * The session is JSON, optionally base64url-encoded with a `base64-` prefix,
 * and split across `<key>.0`, `<key>.1`, … when it outgrows one cookie. Uses
 * the library's own helpers, so a format change there cannot silently leave
 * this reading the old one.
 */
export async function accessTokenFromCookies(
  cookieHeader: string | null | undefined,
  storageKey: string,
): Promise<string | null> {
  if (!cookieHeader) return null;
  const cookies = new Map(
    parseCookieHeader(cookieHeader).map(({ name, value }) => [name, value ?? ''] as const),
  );
  const raw = await combineChunks(storageKey, (name) => cookies.get(name) ?? null);
  if (!raw) return null;
  let json = raw;
  if (raw.startsWith(BASE64_PREFIX)) {
    try {
      json = stringFromBase64URL(raw.slice(BASE64_PREFIX.length));
    } catch {
      return null;
    }
  }
  try {
    const session = JSON.parse(json) as { access_token?: unknown };
    return typeof session.access_token === 'string' ? session.access_token : null;
  } catch {
    return null;
  }
}

export interface SupabaseVerifierOptions {
  /** `https://<ref>.supabase.co`, or the self-hosted GoTrue's public URL. */
  supabaseUrl: string;
  /** Self-host only: GoTrue's HS256 secret. Hosted projects use their published keys. */
  jwtSecret?: string;
  /** Tests: a key source in place of the project's JWKS endpoint. */
  keys?: JWTVerifyGetKey;
}

export function createSupabaseVerifier(options: SupabaseVerifierOptions) {
  const issuer = `${options.supabaseUrl.replace(/\/+$/, '')}/auth/v1`;
  const secret = options.jwtSecret ? new TextEncoder().encode(options.jwtSecret) : null;
  const keys =
    options.keys ??
    (secret ? null : createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`)));

  return {
    /** The caller, or null for anything that is not a live, signed-in user's token. */
    async verify(token: string | null | undefined): Promise<SupabaseClaims | null> {
      if (!token || token.length > 8192) return null;
      try {
        const { payload } = secret
          ? await jwtVerify(token, secret, {
              issuer,
              audience: 'authenticated',
              algorithms: ['HS256'],
            })
          : await jwtVerify(token, keys as JWTVerifyGetKey, {
              issuer,
              audience: 'authenticated',
              algorithms: ['ES256', 'RS256'],
            });
        if (payload.role !== 'authenticated') return null;
        if (typeof payload.sub !== 'string' || !UUID.test(payload.sub)) return null;
        if (typeof payload.session_id !== 'string' || payload.session_id.length === 0) return null;
        return {
          userId: payload.sub.toLowerCase(),
          sessionId: payload.session_id,
          email: typeof payload.email === 'string' ? payload.email : null,
        };
      } catch {
        // Expired, wrong issuer, wrong key, malformed: all simply "not signed in".
        return null;
      }
    },
  };
}

export type SupabaseVerifier = ReturnType<typeof createSupabaseVerifier>;

/**
 * Reads the caller's Supabase session from a request's cookies.
 *
 * Null for no cookie, a mangled one, or a token that does not verify (expired
 * included): all of them mean "not signed in through Supabase", and the caller
 * moves on to the next credential.
 */
export function supabaseCookieReader(
  verifier: SupabaseVerifier,
  cookieName: string = STOOP_AUTH_COOKIE,
) {
  return async (headers: Headers): Promise<SupabaseClaims | null> =>
    verifier.verify(await accessTokenFromCookies(headers.get('cookie'), cookieName));
}

export type SupabaseCookieReader = ReturnType<typeof supabaseCookieReader>;
