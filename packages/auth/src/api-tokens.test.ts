import { createHash } from 'node:crypto';

import type { Database } from '@sprintwire/db';
import { describe, expect, it } from 'vitest';

import {
  API_TOKEN_PREFIX,
  type StoredApiToken,
  constantTimeEquals,
  createApiToken,
  evaluateApiToken,
  generateApiToken,
  hashApiToken,
  looksLikeApiToken,
  verifyApiToken,
} from './api-tokens.js';

/**
 * These are security properties, not behaviour tests. Each one names the
 * guarantee it protects: a failure here means a database dump becomes a set of
 * working credentials, or that a revoked token still opens the door.
 */

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const TOKEN_ID = '33333333-3333-4333-8333-333333333333';

const NOW = new Date('2026-01-01T00:00:00.000Z');
const HOUR = 60 * 60 * 1000;

function storedToken(overrides: Partial<StoredApiToken> = {}): StoredApiToken {
  return {
    id: TOKEN_ID,
    workspaceId: WORKSPACE_ID,
    userId: USER_ID,
    name: 'Claude Code',
    prefix: API_TOKEN_PREFIX,
    tokenHash: hashApiToken('placeholder'),
    scopes: [],
    maxRole: null,
    lastUsedAt: null,
    expiresAt: null,
    revokedAt: null,
    createdAt: NOW,
    ...overrides,
  };
}

/**
 * Captures what `createApiToken` actually writes, so we can inspect the row.
 *
 * `returning` projects onto the requested column set the way drizzle does —
 * otherwise the fake would hand back columns the real query never selects, and
 * the "no hash on a read path" assertion would be testing nothing.
 */
function makeInsertDb() {
  const inserted: Record<string, unknown>[] = [];
  const db = {
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        inserted.push(values);
        const row: Record<string, unknown> = { id: TOKEN_ID, createdAt: NOW, ...values };
        return {
          returning: async (columns?: Record<string, unknown>) => {
            if (!columns) return [row];
            return [Object.fromEntries(Object.keys(columns).map((key) => [key, row[key] ?? null]))];
          },
        };
      },
    }),
  } as unknown as Database;
  return { db, inserted };
}

/**
 * Serves one stored row to `verifyApiToken` and records the touch.
 *
 * Both go through `db.execute`, because both statements run before a workspace
 * scope exists and `api_tokens` is under a FORCE'd workspace policy — see
 * migration 0007. This fake models the SQL layer for that reason, and the
 * assertion that it is the *right* SQL belongs to
 * `api-tokens.integration.test.ts`, which runs it against Postgres as a role
 * the policy actually applies to. A fake cannot have caught the bug that
 * migration exists for, and did not.
 */
function makeSelectDb(rows: StoredApiToken[]) {
  const statements: Array<{ text: string; params: unknown[] }> = [];
  const db = {
    execute: async (statement: unknown) => {
      const call = render(statement);
      statements.push(call);
      if (call.text.includes('sprintwire_touch_api_token')) return [];
      return rows.map(toRow);
    },
  } as unknown as Database;
  return {
    db,
    statements,
    touches: () => statements.filter((call) => call.text.includes('touch')),
  };
}

/** The column names the lookup function returns, which is raw SQL, not drizzle. */
function toRow(token: StoredApiToken): Record<string, unknown> {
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

/**
 * A drizzle `sql` template, split into its literal text and its bound values.
 *
 * The literals identify which of the two functions is being called; the bound
 * values are what the assertions about hashing are actually about. Reading only
 * the literals would let an IP address in the clear pass unnoticed, which is
 * the one thing the touch path must not do.
 */
function render(statement: unknown): { text: string; params: unknown[] } {
  const chunks = (statement as { queryChunks?: unknown[] })?.queryChunks ?? [];
  const text: string[] = [];
  const params: unknown[] = [];

  for (const chunk of chunks) {
    const value = (chunk as { value?: unknown })?.value;
    if (Array.isArray(value)) {
      text.push(value.join(''));
    } else if (value !== undefined) {
      params.push(value);
    } else if (typeof chunk !== 'object') {
      params.push(chunk);
    }
  }

  return { text: text.join(' '), params };
}

describe('token generation', () => {
  it('produces a greppable, prefixed token with a matching digest', () => {
    const generated = generateApiToken();

    expect(generated.token.startsWith(`${API_TOKEN_PREFIX}_`)).toBe(true);
    expect(generated.prefix).toBe(API_TOKEN_PREFIX);
    // The `prefix` column is documented as the first eight characters.
    expect(generated.token.slice(0, 8)).toBe(generated.prefix);
    expect(generated.tokenHash).toBe(createHash('sha256').update(generated.token).digest('hex'));
  });

  it('never repeats a token', () => {
    const tokens = new Set(Array.from({ length: 200 }, () => generateApiToken().token));
    expect(tokens.size).toBe(200);
  });

  it('rejects anything that is not one of our tokens', () => {
    expect(looksLikeApiToken('')).toBe(false);
    expect(looksLikeApiToken(API_TOKEN_PREFIX)).toBe(false);
    expect(looksLikeApiToken(`${API_TOKEN_PREFIX}_`)).toBe(false);
    expect(looksLikeApiToken('Bearer abc')).toBe(false);
    expect(looksLikeApiToken(generateApiToken().token)).toBe(true);
  });
});

describe('storage', () => {
  it('writes only the hash — the plaintext never reaches the database', async () => {
    const { db, inserted } = makeInsertDb();

    const result = await createApiToken(db, {
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      name: 'Claude Code',
    });

    expect(inserted).toHaveLength(1);
    const row = inserted[0];
    if (!row) throw new Error('expected an inserted row');

    expect(row.tokenHash).toBe(hashApiToken(result.token));
    expect(row.tokenHash).not.toBe(result.token);

    // Belt and braces: no column anywhere in the row contains the secret, in
    // whole or in part. The prefix is public and is the one allowed overlap.
    const secret = result.token.slice(API_TOKEN_PREFIX.length + 1);
    const serialized = JSON.stringify(row);
    expect(serialized).not.toContain(result.token);
    expect(serialized).not.toContain(secret);
  });

  it('returns the plaintext exactly once, and never from the record', async () => {
    const { db } = makeInsertDb();

    const result = await createApiToken(db, {
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      name: 'Claude Code',
    });

    expect(result.token).toBeTruthy();
    expect(JSON.stringify(result.record)).not.toContain(result.token);
    expect(result.record).not.toHaveProperty('tokenHash');
  });

  it('refuses an expiry that has already passed', async () => {
    const { db } = makeInsertDb();

    await expect(
      createApiToken(
        db,
        {
          workspaceId: WORKSPACE_ID,
          userId: USER_ID,
          name: 'Stale',
          expiresAt: new Date(NOW.getTime() - HOUR),
        },
        NOW,
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});

describe('constant-time comparison', () => {
  it('matches identical digests and rejects differing ones', () => {
    const a = hashApiToken('one');
    const b = hashApiToken('two');

    expect(constantTimeEquals(a, a)).toBe(true);
    expect(constantTimeEquals(a, b)).toBe(false);
  });

  it('returns false rather than throwing on a length mismatch', () => {
    // `timingSafeEqual` throws on unequal lengths; the guard must absorb that.
    expect(() => constantTimeEquals(hashApiToken('one'), 'short')).not.toThrow();
    expect(constantTimeEquals(hashApiToken('one'), 'short')).toBe(false);
    expect(constantTimeEquals('', '')).toBe(true);
  });

  it('answers "no" instead of throwing when a stored value is not a string', () => {
    // Reached with whatever the database returned; a shape anomaly on the
    // authentication path must not become a 500.
    const missing = undefined as unknown as string;
    expect(() => constantTimeEquals(hashApiToken('one'), missing)).not.toThrow();
    expect(constantTimeEquals(hashApiToken('one'), missing)).toBe(false);
    expect(constantTimeEquals(missing, missing)).toBe(false);
  });
});

describe('evaluateApiToken', () => {
  const generated = generateApiToken();

  it('accepts a live token', () => {
    const result = evaluateApiToken(
      storedToken({ tokenHash: generated.tokenHash }),
      generated.tokenHash,
      NOW,
    );

    expect(result).toEqual({
      ok: true,
      token: expect.objectContaining({ id: TOKEN_ID, workspaceId: WORKSPACE_ID }),
    });
    if (!result.ok) throw new Error('expected a valid token');
    expect(result.token).not.toHaveProperty('tokenHash');
  });

  it('rejects an unknown digest', () => {
    expect(evaluateApiToken(undefined, generated.tokenHash, NOW)).toEqual({
      ok: false,
      reason: 'unknown',
    });
  });

  it('rejects a digest that does not match the stored row', () => {
    const other = generateApiToken();
    expect(
      evaluateApiToken(storedToken({ tokenHash: generated.tokenHash }), other.tokenHash, NOW),
    ).toEqual({ ok: false, reason: 'unknown' });
  });

  it('rejects an expired token', () => {
    const stored = storedToken({
      tokenHash: generated.tokenHash,
      expiresAt: new Date(NOW.getTime() - 1),
    });

    expect(evaluateApiToken(stored, generated.tokenHash, NOW)).toEqual({
      ok: false,
      reason: 'expired',
    });
  });

  it('accepts a token whose expiry is still in the future', () => {
    const stored = storedToken({
      tokenHash: generated.tokenHash,
      expiresAt: new Date(NOW.getTime() + HOUR),
    });

    expect(evaluateApiToken(stored, generated.tokenHash, NOW).ok).toBe(true);
  });

  it('rejects a revoked token even when it has not expired', () => {
    const stored = storedToken({
      tokenHash: generated.tokenHash,
      expiresAt: new Date(NOW.getTime() + HOUR),
      revokedAt: new Date(NOW.getTime() - 1),
    });

    expect(evaluateApiToken(stored, generated.tokenHash, NOW)).toEqual({
      ok: false,
      reason: 'revoked',
    });
  });

  it('prefers "revoked" over "expired" when a token is both', () => {
    const stored = storedToken({
      tokenHash: generated.tokenHash,
      expiresAt: new Date(NOW.getTime() - HOUR),
      revokedAt: new Date(NOW.getTime() - HOUR),
    });

    expect(evaluateApiToken(stored, generated.tokenHash, NOW)).toEqual({
      ok: false,
      reason: 'revoked',
    });
  });
});

describe('verifyApiToken', () => {
  it('resolves a live token and records the use', async () => {
    const generated = generateApiToken();
    const { db, touches } = makeSelectDb([storedToken({ tokenHash: generated.tokenHash })]);

    const result = await verifyApiToken(db, generated.token, { now: NOW, ip: '203.0.113.7' });

    expect(result.ok).toBe(true);
    expect(touches()).toHaveLength(1);
    const touch = touches()[0];
    if (!touch) throw new Error('expected a use to be recorded');

    // The address is stored as a digest, never in the clear.
    expect(touch.params).not.toContain('203.0.113.7');
    expect(touch.params).toContain(createHash('sha256').update('203.0.113.7').digest('hex'));
  });

  it('rejects a malformed credential without touching the database', async () => {
    const { db, touches } = makeSelectDb([]);

    expect(await verifyApiToken(db, 'not-a-sprintwire-token', { now: NOW })).toEqual({
      ok: false,
      reason: 'malformed',
    });
    expect(touches()).toHaveLength(0);
  });

  it('rejects an expired token and does not record a use', async () => {
    const generated = generateApiToken();
    const { db, touches } = makeSelectDb([
      storedToken({ tokenHash: generated.tokenHash, expiresAt: new Date(NOW.getTime() - 1) }),
    ]);

    expect(await verifyApiToken(db, generated.token, { now: NOW })).toEqual({
      ok: false,
      reason: 'expired',
    });
    expect(touches()).toHaveLength(0);
  });

  it('rejects a revoked token and does not record a use', async () => {
    const generated = generateApiToken();
    const { db, touches } = makeSelectDb([
      storedToken({ tokenHash: generated.tokenHash, revokedAt: new Date(NOW.getTime() - 1) }),
    ]);

    expect(await verifyApiToken(db, generated.token, { now: NOW })).toEqual({
      ok: false,
      reason: 'revoked',
    });
    expect(touches()).toHaveLength(0);
  });

  it('rejects a well-formed token that is not in the database', async () => {
    const { db } = makeSelectDb([]);

    expect(await verifyApiToken(db, generateApiToken().token, { now: NOW })).toEqual({
      ok: false,
      reason: 'unknown',
    });
  });

  it('can verify without spending the token', async () => {
    const generated = generateApiToken();
    const { db, touches } = makeSelectDb([storedToken({ tokenHash: generated.tokenHash })]);

    expect((await verifyApiToken(db, generated.token, { now: NOW, touch: false })).ok).toBe(true);
    expect(touches()).toHaveLength(0);
  });
});
