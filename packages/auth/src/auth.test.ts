import type { Database } from '@sprintwire/db';
import { describe, expect, it } from 'vitest';

import { type AuthEnvSource, createAuth, readAuthEnv, resolveSocialProviders } from './auth.js';

/**
 * The boot contract: a self-hoster who has set nothing but `BETTER_AUTH_SECRET`
 * gets a working server with email sign-in and no OAuth buttons. Anything that
 * turns a missing optional provider into a crash breaks §2's "one command to
 * run it", so it is pinned here.
 */

const SECRET = 'a'.repeat(48);

/** `betterAuth` only stores the handle at construction; it issues no queries. */
const stubDb = {} as unknown as Database;

function env(overrides: AuthEnvSource = {}): AuthEnvSource {
  // `BETTER_AUTH_URL` is not part of the OAuth question; it is set here only so
  // better-auth's "no base URL" advisory does not drown out real test output.
  return { BETTER_AUTH_SECRET: SECRET, BETTER_AUTH_URL: 'https://work.example.com', ...overrides };
}

describe('readAuthEnv', () => {
  it('accepts a bare minimum environment', () => {
    expect(readAuthEnv(env())).toMatchObject({
      BETTER_AUTH_SECRET: SECRET,
      NODE_ENV: 'development',
    });
  });

  it('names the offending variables without ever echoing their values', () => {
    const badSecret = 'too-short';

    try {
      readAuthEnv({ BETTER_AUTH_SECRET: badSecret });
      throw new Error('expected readAuthEnv to reject a short secret');
    } catch (error) {
      const thrown = error as { code?: string; message?: string; details?: unknown };
      expect(thrown.code).toBe('VALIDATION_FAILED');
      expect(thrown.message).toContain('BETTER_AUTH_SECRET');
      expect(JSON.stringify(thrown.details)).not.toContain(badSecret);
      expect(thrown.message).not.toContain(badSecret);
    }
  });

  it('accepts an environment with nothing but the signing secret', () => {
    expect(readAuthEnv({ BETTER_AUTH_SECRET: SECRET }).BETTER_AUTH_URL).toBeUndefined();
  });

  it('rejects a malformed base URL', () => {
    expect(() => readAuthEnv(env({ BETTER_AUTH_URL: 'not-a-url' }))).toThrowError(
      /BETTER_AUTH_URL/,
    );
  });
});

describe('resolveSocialProviders', () => {
  it('registers nothing when no OAuth credentials are present', () => {
    expect(resolveSocialProviders(readAuthEnv(env()))).toEqual({});
  });

  it('registers only the providers that are fully configured', () => {
    const providers = resolveSocialProviders(
      readAuthEnv(env({ GITHUB_CLIENT_ID: 'id', GITHUB_CLIENT_SECRET: 'secret' })),
    );

    expect(providers.github).toEqual({ clientId: 'id', clientSecret: 'secret' });
    expect(providers.google).toBeUndefined();
  });

  it('refuses to boot on a half-configured provider', () => {
    // Silently disabling a sign-in method the operator believes they enabled is
    // worse than refusing to start: the failure would surface as user reports.
    expect(() => resolveSocialProviders(readAuthEnv(env({ GOOGLE_CLIENT_ID: 'id' })))).toThrowError(
      /GOOGLE_CLIENT_SECRET/,
    );
    expect(() =>
      resolveSocialProviders(readAuthEnv(env({ GOOGLE_CLIENT_SECRET: 'secret' }))),
    ).toThrowError(/GOOGLE_CLIENT_ID/);
  });
});

describe('createAuth', () => {
  it('boots with no OAuth environment set', () => {
    const auth = createAuth({ db: stubDb, env: env() });

    expect(auth.options.emailAndPassword?.enabled).toBe(true);
    expect(auth.options.emailAndPassword?.requireEmailVerification).toBe(true);
    expect(auth.options.socialProviders).toEqual({});
  });

  it('meters authentication attempts with the shared constant', () => {
    const auth = createAuth({ db: stubDb, env: env() });
    const rules = auth.options.rateLimit?.customRules ?? {};

    expect(auth.options.rateLimit?.enabled).toBe(true);
    expect(rules['/sign-in/email']).toEqual({ window: 60, max: 10 });
    expect(rules['/sign-up/email']).toEqual({ window: 60, max: 10 });
  });

  it('leaves the CSRF origin check on', () => {
    const auth = createAuth({ db: stubDb, env: env({ APP_URL: 'https://work.example.com' }) });

    // The compiler already proves this: `advanced` is the literal we passed, and
    // it has no such key. Asserted at runtime too, so a future edit that adds
    // one fails here instead of quietly turning the origin check off.
    expect('disableCSRFCheck' in (auth.options.advanced ?? {})).toBe(false);
    expect(auth.options.trustedOrigins).toContain('https://work.example.com');
  });

  it('hardens cookies in production and relaxes `secure` for plain-HTTP self-hosts', () => {
    const prod = createAuth({ db: stubDb, env: env({ NODE_ENV: 'production' }) });
    const dev = createAuth({ db: stubDb, env: env({ NODE_ENV: 'development' }) });

    expect(prod.options.advanced?.useSecureCookies).toBe(true);
    expect(prod.options.advanced?.defaultCookieAttributes).toMatchObject({
      httpOnly: true,
      sameSite: 'lax',
      secure: true,
    });
    expect(dev.options.advanced?.useSecureCookies).toBe(false);
    // `httpOnly` is never negotiable, whatever the deployment looks like.
    expect(dev.options.advanced?.defaultCookieAttributes).toMatchObject({ httpOnly: true });
  });

  it('registers both providers when both are configured', () => {
    const auth = createAuth({
      db: stubDb,
      env: env({
        GITHUB_CLIENT_ID: 'gh',
        GITHUB_CLIENT_SECRET: 'gh-secret',
        GOOGLE_CLIENT_ID: 'go',
        GOOGLE_CLIENT_SECRET: 'go-secret',
      }),
    });

    expect(Object.keys(auth.options.socialProviders ?? {}).sort()).toEqual(['github', 'google']);
  });
});

describe('empty environment variables', () => {
  // Compose passes optional variables as `${VAR:-}`, which arrives as "" and
  // not as absent. Treating that as "present but invalid" made the server
  // crash-loop on a default install where nobody had asked for OAuth at all.
  it('treats an empty OAuth credential as unset rather than invalid', () => {
    const env = readAuthEnv({
      BETTER_AUTH_SECRET: 'x'.repeat(32),
      GITHUB_CLIENT_ID: '',
      GITHUB_CLIENT_SECRET: '',
      GOOGLE_CLIENT_ID: '',
      GOOGLE_CLIENT_SECRET: '',
    });

    expect(env.GITHUB_CLIENT_ID).toBeUndefined();
    expect(resolveSocialProviders(env)).toEqual({});
  });

  it('still refuses a genuinely half-configured provider', () => {
    const env = readAuthEnv({
      BETTER_AUTH_SECRET: 'x'.repeat(32),
      GITHUB_CLIENT_ID: 'real-id',
      GITHUB_CLIENT_SECRET: '',
    });

    expect(() => resolveSocialProviders(env)).toThrow(/half configured/i);
  });
});
