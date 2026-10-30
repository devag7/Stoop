import { stringToBase64URL } from '@supabase/ssr';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';

import {
  STOOP_AUTH_COOKIE,
  accessTokenFromCookies,
  createSupabaseVerifier,
  supabaseCookieReader,
} from './supabase.js';

const URL_HOSTED = 'https://abcdxyz.supabase.co';
const ISSUER = `${URL_HOSTED}/auth/v1`;
const USER = '0a7c2b1e-4c1d-4f00-9a11-00000000a11c';
const SESSION = 'b1b2b3b4-0000-4000-8000-000000000001';

let signingKey: CryptoKey;
let otherKey: CryptoKey;
let verifier: ReturnType<typeof createSupabaseVerifier>;

beforeAll(async () => {
  const pair = await generateKeyPair('ES256');
  const other = await generateKeyPair('ES256');
  signingKey = pair.privateKey;
  otherKey = other.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'ES256' };
  verifier = createSupabaseVerifier({
    supabaseUrl: URL_HOSTED,
    keys: createLocalJWKSet({ keys: [jwk] }),
  });
});

function token(claims: Record<string, unknown> = {}, key: CryptoKey = signingKey, issuer = ISSUER) {
  return new SignJWT({
    role: 'authenticated',
    session_id: SESSION,
    email: 'ada@example.com',
    ...claims,
  })
    .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
    .setSubject(USER)
    .setIssuer(issuer)
    .setAudience('authenticated')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(key);
}

describe('verifying Supabase access tokens', () => {
  it('accepts a signed-in user and returns who they are', async () => {
    expect(await verifier.verify(await token())).toEqual({
      userId: USER,
      sessionId: SESSION,
      email: 'ada@example.com',
    });
  });

  it('refuses the anon and service_role keys, which are JWTs from the same project', async () => {
    expect(await verifier.verify(await token({ role: 'anon' }))).toBeNull();
    expect(await verifier.verify(await token({ role: 'service_role' }))).toBeNull();
  });

  it('refuses another key, another project, a token without a session, and junk', async () => {
    expect(await verifier.verify(await token({}, otherKey))).toBeNull();
    expect(
      await verifier.verify(await token({}, signingKey, 'https://other.supabase.co/auth/v1')),
    ).toBeNull();
    expect(await verifier.verify(await token({ session_id: undefined }))).toBeNull();
    expect(await verifier.verify('not.a.jwt')).toBeNull();
    expect(await verifier.verify(null)).toBeNull();
  });

  it('refuses an expired token', async () => {
    const expired = await new SignJWT({ role: 'authenticated', session_id: SESSION })
      .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
      .setSubject(USER)
      .setIssuer(ISSUER)
      .setAudience('authenticated')
      .setIssuedAt(Math.floor(Date.now() / 1000) - 7200)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 3600)
      .sign(signingKey);
    expect(await verifier.verify(expired)).toBeNull();
  });

  it('verifies a self-hosted GoTrue token with the shared secret, and nothing else', async () => {
    const secret = 'self-host-gotrue-secret-at-least-32-chars!';
    const selfHost = createSupabaseVerifier({
      supabaseUrl: 'http://localhost:9999',
      jwtSecret: secret,
    });
    const signed = await new SignJWT({ role: 'authenticated', session_id: SESSION })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(USER)
      .setIssuer('http://localhost:9999/auth/v1')
      .setAudience('authenticated')
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode(secret));
    expect(await selfHost.verify(signed)).toMatchObject({ userId: USER });
    // Same secret, but issued by a different GoTrue: not ours.
    const foreign = await new SignJWT({ role: 'authenticated', session_id: SESSION })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(USER)
      .setIssuer('http://elsewhere:9999/auth/v1')
      .setAudience('authenticated')
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode(secret));
    expect(await selfHost.verify(foreign)).toBeNull();
    // An asymmetric token presented to an HS256 install is refused, not confused.
    expect(await selfHost.verify(await token())).toBeNull();
  });
});

describe('reading the session cookie @supabase/ssr writes', () => {
  const key = STOOP_AUTH_COOKIE;
  const session = (access: string) => JSON.stringify({ access_token: access, refresh_token: 'r' });

  it('uses one fixed name, whatever the project URL', () => {
    expect(key).toBe('sb-stoop-auth-token');
  });

  it('reads a plain cookie and a base64url one', async () => {
    expect(await accessTokenFromCookies(`${key}=${encodeURIComponent(session('t1'))}`, key)).toBe(
      't1',
    );
    const encoded = `base64-${stringToBase64URL(session('t2'))}`;
    expect(await accessTokenFromCookies(`other=1; ${key}=${encoded}`, key)).toBe('t2');
  });

  it('joins a session split across chunked cookies', async () => {
    const encoded = `base64-${stringToBase64URL(session('a'.repeat(5000)))}`;
    const half = Math.ceil(encoded.length / 2);
    const header = `${key}.0=${encoded.slice(0, half)}; ${key}.1=${encoded.slice(half)}`;
    expect(await accessTokenFromCookies(header, key)).toBe('a'.repeat(5000));
  });

  it('returns null when there is no session or it is mangled', async () => {
    expect(await accessTokenFromCookies(null, key)).toBeNull();
    expect(await accessTokenFromCookies('unrelated=1', key)).toBeNull();
    expect(await accessTokenFromCookies(`${key}=base64-%%%`, key)).toBeNull();
    expect(await accessTokenFromCookies(`${key}={not json`, key)).toBeNull();
  });
});

describe('the cookie reader', () => {
  const cookie = (access: string) =>
    `${STOOP_AUTH_COOKIE}=base64-${stringToBase64URL(JSON.stringify({ access_token: access }))}`;

  it('returns the claims of a signed-in user from the cookie', async () => {
    const read = supabaseCookieReader(verifier);
    const claims = await read(new Headers({ cookie: cookie(await token()) }));
    expect(claims?.userId).toBe(USER);
  });

  it('ignores the same session under another cookie name', async () => {
    const read = supabaseCookieReader(verifier);
    const other = `sb-abcdxyz-auth-token=base64-${stringToBase64URL(
      JSON.stringify({ access_token: await token() }),
    )}`;
    expect(await read(new Headers({ cookie: other }))).toBeNull();
    expect(await read(new Headers())).toBeNull();
  });
});
