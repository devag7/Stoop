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

/** Serves one stored row to `verifyApiToken` and records the `lastUsedAt` write. */
function makeSelectDb(rows: StoredApiToken[]) {
  const updates: Record<string, unknown>[] = [];
  const db = {
    select: () => ({
      from: () => ({
        where: () => ({ limit: async () => rows }),
      }),
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        updates.push(values);
        return { where: async () => undefined };
      },
    }),
  } as unknown as Database;
  return { db, updates };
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
    const { db, updates } = makeSelectDb([storedToken({ tokenHash: generated.tokenHash })]);

    const result = await verifyApiToken(db, generated.token, { now: NOW, ip: '203.0.113.7' });

    expect(result.ok).toBe(true);
    expect(updates).toHaveLength(1);
    const update = updates[0];
    if (!update) throw new Error('expected a lastUsedAt write');
    expect(update.lastUsedAt).toEqual(NOW);
    // The address is stored as a digest, never in the clear.
    expect(update.lastUsedIpHash).not.toBe('203.0.113.7');
    expect(update.lastUsedIpHash).toBe(createHash('sha256').update('203.0.113.7').digest('hex'));
  });

  it('rejects a malformed credential without touching the database', async () => {
    const { db, updates } = makeSelectDb([]);

    expect(await verifyApiToken(db, 'not-a-sprintwire-token', { now: NOW })).toEqual({
      ok: false,
      reason: 'malformed',
    });
    expect(updates).toHaveLength(0);
  });

  it('rejects an expired token and does not record a use', async () => {
    const generated = generateApiToken();
    const { db, updates } = makeSelectDb([
      storedToken({ tokenHash: generated.tokenHash, expiresAt: new Date(NOW.getTime() - 1) }),
    ]);

    expect(await verifyApiToken(db, generated.token, { now: NOW })).toEqual({
      ok: false,
      reason: 'expired',
    });
    expect(updates).toHaveLength(0);
  });

  it('rejects a revoked token and does not record a use', async () => {
    const generated = generateApiToken();
    const { db, updates } = makeSelectDb([
      storedToken({ tokenHash: generated.tokenHash, revokedAt: new Date(NOW.getTime() - 1) }),
    ]);

    expect(await verifyApiToken(db, generated.token, { now: NOW })).toEqual({
      ok: false,
      reason: 'revoked',
    });
    expect(updates).toHaveLength(0);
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
    const { db, updates } = makeSelectDb([storedToken({ tokenHash: generated.tokenHash })]);

    expect((await verifyApiToken(db, generated.token, { now: NOW, touch: false })).ok).toBe(true);
    expect(updates).toHaveLength(0);
  });
});
