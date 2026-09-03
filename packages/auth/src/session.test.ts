import type { Database } from '@sprintwire/db';
import { AppError } from '@sprintwire/shared';
import { describe, expect, it } from 'vitest';

import { type StoredApiToken, generateApiToken, hashApiToken } from './api-tokens.js';
import {
  APPROVAL_HEADER,
  AuthAttemptLimiter,
  type CookieSessionResolver,
  betterAuthSessionResolver,
  readBearerToken,
  readClientIp,
  resolveActor,
} from './session.js';

/**
 * Two doors, one shape. The procedure layer must not be able to tell a browser
 * session from an MCP token, because any difference between them is a place
 * where an authorization check could apply to one and not the other.
 */

const USER_ID = '22222222-2222-4222-8222-222222222222';
const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-01-01T00:00:00.000Z');

const anonymous: CookieSessionResolver = async () => null;

/** `user: null` models a token whose owner row has since been soft-deleted. */
function makeTokenDb(
  stored: StoredApiToken | undefined,
  user: { id: string; email: string } | null = { id: USER_ID, email: 'dev@x.io' },
) {
  const db = {
    // The token lookup and the touch both go through `db.execute`, because both
    // run before a workspace scope exists and `api_tokens` is under a FORCE'd
    // workspace policy — see migration 0007. The owning user is read normally,
    // after the caller is known.
    execute: async (statement: unknown) => {
      const text = JSON.stringify((statement as { queryChunks?: unknown[] })?.queryChunks ?? []);
      if (text.includes('touch')) return [];
      return stored ? [asRow(stored)] : [];
    },
    select: () => ({
      from: () => ({
        where: () => ({ limit: async () => (user ? [user] : []) }),
      }),
    }),
  } as unknown as Database;
  return db;
}

/** The snake-case shape the lookup function returns, since it is raw SQL. */
function asRow(token: StoredApiToken): Record<string, unknown> {
  return {
    id: token.id,
    workspace_id: token.workspaceId,
    user_id: token.userId,
    name: token.name,
    prefix: token.prefix,
    token_hash: token.tokenHash,
    scopes: token.scopes,
    max_role: token.maxRole,
    last_used_at: token.lastUsedAt,
    expires_at: token.expiresAt,
    revoked_at: token.revokedAt,
    created_at: token.createdAt,
  };
}

function storedToken(tokenHash: string, overrides: Partial<StoredApiToken> = {}): StoredApiToken {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    workspaceId: WORKSPACE_ID,
    userId: USER_ID,
    name: 'Claude Code',
    prefix: 'swk_live',
    tokenHash,
    scopes: [],
    maxRole: null,
    lastUsedAt: null,
    expiresAt: null,
    revokedAt: null,
    createdAt: NOW,
    ...overrides,
  };
}

function request(headers: Record<string, string> = {}): Request {
  return new Request('https://work.example.com/trpc/workItem.list', { headers });
}

describe('header parsing', () => {
  it('takes the left-most address from a forwarded chain', () => {
    const headers = new Headers({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1, 10.0.0.2' });
    expect(readClientIp(headers)).toBe('203.0.113.7');
  });

  it('prefers a proxy-set single address over the chain', () => {
    const headers = new Headers({ 'x-real-ip': '198.51.100.4', 'x-forwarded-for': '203.0.113.7' });
    expect(readClientIp(headers)).toBe('198.51.100.4');
  });

  it('reads a bearer token case-insensitively and ignores other schemes', () => {
    expect(readBearerToken(new Headers({ authorization: 'Bearer abc' }))).toBe('abc');
    expect(readBearerToken(new Headers({ authorization: 'bearer abc' }))).toBe('abc');
    expect(readBearerToken(new Headers({ authorization: 'Basic abc' }))).toBeUndefined();
    expect(readBearerToken(new Headers({ authorization: 'Bearer ' }))).toBeUndefined();
    expect(readBearerToken(new Headers())).toBeUndefined();
  });
});

describe('resolveActor', () => {
  it('returns an anonymous context when no credential is presented', async () => {
    const resolved = await resolveActor(request(), {
      db: makeTokenDb(undefined),
      cookieSession: anonymous,
      now: NOW,
    });

    expect(resolved).toMatchObject({ session: null, actor: null, credential: null });
  });

  it('maps a cookie session onto the Context shape', async () => {
    const cookieSession: CookieSessionResolver = async () => ({
      user: { id: USER_ID, email: 'dev@x.io' },
      session: { activeWorkspaceId: WORKSPACE_ID },
    });

    const resolved = await resolveActor(request({ 'user-agent': 'Firefox' }), {
      db: makeTokenDb(undefined),
      cookieSession,
      now: NOW,
    });

    expect(resolved.session).toEqual({
      userId: USER_ID,
      email: 'dev@x.io',
      activeWorkspaceId: WORKSPACE_ID,
    });
    expect(resolved.actor).toEqual({ kind: 'human', userId: USER_ID });
    expect(resolved.request.userAgent).toBe('Firefox');
    expect(resolved.credential).toBe('cookie');
  });

  it('maps an API token onto the same shape, scoped to the token workspace', async () => {
    const generated = generateApiToken();

    const resolved = await resolveActor(
      request({ authorization: `Bearer ${generated.token}`, 'x-real-ip': '203.0.113.7' }),
      { db: makeTokenDb(storedToken(generated.tokenHash)), cookieSession: anonymous, now: NOW },
    );

    expect(resolved.session).toEqual({
      userId: USER_ID,
      email: 'dev@x.io',
      activeWorkspaceId: WORKSPACE_ID,
    });
    // An API token acts as an agent, never as a person.
    //
    // This asserted `human` until Phase 4, with a comment saying a token never
    // yields an agent — which locked the bug in place. The credential §8
    // documents as Claude's was therefore exempt from `agentCan` and from
    // confirm-before-write, so a token for an owner could delete the workspace,
    // and every mutation ran on first contact with nobody watching. The MCP
    // server was the first thing to use one and created a project without
    // asking. `origin` stays unset: a token cannot know whether it is Claude, a
    // shell script or a webhook, and a guess in the audit log is worse than a
    // blank.
    expect(resolved.actor).toEqual({ kind: 'agent', userId: USER_ID });
    expect(resolved.credential).toBe('api_token');
    expect(resolved.apiToken).not.toHaveProperty('tokenHash');
  });

  it('gives a cookie session a human, which is the whole distinction', async () => {
    // The other half of the pair above. If both were agents nothing in the
    // product would work; if both were humans nothing would be confirmed.
    const cookieSession: CookieSessionResolver = async () => ({
      user: { id: USER_ID, email: 'dev@x.io' },
      session: { activeWorkspaceId: null },
    });

    const resolved = await resolveActor(request(), {
      db: makeTokenDb(undefined),
      cookieSession,
      now: NOW,
    });

    expect(resolved.actor).toEqual({ kind: 'human', userId: USER_ID });
  });

  it('carries the approval token through for confirm-before-write', async () => {
    const cookieSession: CookieSessionResolver = async () => ({
      user: { id: USER_ID, email: 'dev@x.io' },
      session: { activeWorkspaceId: null },
    });

    const resolved = await resolveActor(request({ [APPROVAL_HEADER]: 'approval-123' }), {
      db: makeTokenDb(undefined),
      cookieSession,
      now: NOW,
    });

    expect(resolved.request.approvalToken).toBe('approval-123');
    expect(resolved.session?.activeWorkspaceId).toBeUndefined();
  });

  it('rejects a revoked token rather than silently downgrading to anonymous', async () => {
    const generated = generateApiToken();
    const stored = storedToken(generated.tokenHash, { revokedAt: new Date(NOW.getTime() - 1) });

    const failure = resolveActor(request({ authorization: `Bearer ${generated.token}` }), {
      db: makeTokenDb(stored),
      cookieSession: anonymous,
      now: NOW,
    });

    await expect(failure).rejects.toBeInstanceOf(AppError);
    await expect(failure).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('rejects a valid token whose owner has been deleted', async () => {
    const generated = generateApiToken();

    await expect(
      resolveActor(request({ authorization: `Bearer ${generated.token}` }), {
        db: makeTokenDb(storedToken(generated.tokenHash), null),
        cookieSession: anonymous,
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('meters token attempts and reports when to retry', async () => {
    const limiter = new AuthAttemptLimiter(2, 60_000);
    const generated = generateApiToken();
    const deps = {
      db: makeTokenDb(storedToken(generated.tokenHash)),
      cookieSession: anonymous,
      limiter,
      now: NOW,
    };
    const req = () => request({ authorization: `Bearer ${generated.token}` });

    await resolveActor(req(), deps);
    await resolveActor(req(), deps);

    const failure = resolveActor(req(), deps);
    await expect(failure).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    await expect(failure).rejects.toMatchObject({ retryAfter: 60 });
  });
});

describe('AuthAttemptLimiter', () => {
  it('lets attempts through again once the window slides past', () => {
    const limiter = new AuthAttemptLimiter(1, 1000);

    expect(limiter.check('ip', 0).allowed).toBe(true);
    expect(limiter.check('ip', 500).allowed).toBe(false);
    expect(limiter.check('ip', 1500).allowed).toBe(true);
  });

  it('keeps separate windows per key', () => {
    const limiter = new AuthAttemptLimiter(1, 1000);

    expect(limiter.check('a', 0).allowed).toBe(true);
    expect(limiter.check('b', 0).allowed).toBe(true);
    expect(limiter.check('a', 100).allowed).toBe(false);
  });

  it('forgets keys that have aged out', () => {
    const limiter = new AuthAttemptLimiter(1, 1000);

    limiter.check('a', 0);
    limiter.prune(5000);
    expect(limiter.check('a', 5001).allowed).toBe(true);
  });
});

describe('betterAuthSessionResolver', () => {
  it('narrows a better-auth response at runtime instead of trusting its shape', async () => {
    const resolver = betterAuthSessionResolver({
      api: {
        getSession: async () => ({
          user: { id: USER_ID, email: 'dev@x.io', extra: 'ignored' },
          session: { activeWorkspaceId: WORKSPACE_ID, token: 'should-not-leak' },
        }),
      },
    });

    const result = await resolver(new Headers());
    expect(result).toEqual({
      user: { id: USER_ID, email: 'dev@x.io' },
      session: { activeWorkspaceId: WORKSPACE_ID },
    });
    // Only the two fields we asked for survive — the session token does not.
    expect(JSON.stringify(result)).not.toContain('should-not-leak');
  });

  it('treats a malformed or absent session as signed out', async () => {
    const nullResolver = betterAuthSessionResolver({ api: { getSession: async () => null } });
    const junkResolver = betterAuthSessionResolver({
      api: { getSession: async () => ({ user: { id: 42 } }) },
    });

    expect(await nullResolver(new Headers())).toBeNull();
    expect(await junkResolver(new Headers())).toBeNull();
  });
});

describe('hashApiToken reuse', () => {
  it('is the same digest the session path looks up by', () => {
    const generated = generateApiToken();
    expect(hashApiToken(generated.token)).toBe(generated.tokenHash);
  });
});
