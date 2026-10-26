/**
 * Personal API tokens.
 *
 * These are the credential for the stdio MCP transport (docs/PROJECT.md §8):
 * Claude Desktop and Claude Code hold one in a config file, so the threat model
 * is "this string will end up in plaintext on a laptop and possibly in a shell
 * history". Three consequences shape everything below.
 *
 *   1. The database stores a SHA-256 hash and nothing else. A dump of
 *      `api_tokens` cannot be replayed against the API.
 *   2. The plaintext is returned exactly once, from `createApiToken`. No read
 *      path reconstructs or returns it — see `API_TOKEN_SUMMARY_COLUMNS`.
 *   3. `prefix` is stored so a leaked token can be *identified* in a log without
 *      being reconstructable, and so the owner can recognise theirs in a list.
 *
 * A token narrows its owner's authority and never widens it: `scopes` and
 * `maxRole` are ceilings applied on top of the member's role by the procedure
 * layer, which remains the only path to data.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import { type Database, type Transaction, and, apiTokens, eq, isNull, sql } from '@sprintwire/db';
import { AppError, errors } from '@sprintwire/shared';
import { z } from 'zod';

/* -------------------------------------------------------------------------- */
/*  Token format                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Exactly eight characters, matching the `prefix` column. The scheme is
 * deliberately greppable: a secret scanner can find `swk_live_` in a diff.
 */
export const API_TOKEN_PREFIX = 'swk_live';

/** 256 bits of entropy. Encoded base64url, this is a 43-character secret. */
const TOKEN_SECRET_BYTES = 32;

const HASH_HEX_LENGTH = 64;

export interface GeneratedApiToken {
  /** The plaintext. Hand it to the user once, then let it go out of scope. */
  token: string;
  prefix: string;
  tokenHash: string;
}

/** SHA-256, hex. The only representation of a token that is ever persisted. */
export function hashApiToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * Mint a new token. Pure — it touches no database, which is what lets the
 * "we never store the plaintext" property be tested directly.
 */
export function generateApiToken(): GeneratedApiToken {
  const secret = randomBytes(TOKEN_SECRET_BYTES).toString('base64url');
  const token = `${API_TOKEN_PREFIX}_${secret}`;
  return { token, prefix: API_TOKEN_PREFIX, tokenHash: hashApiToken(token) };
}

export function looksLikeApiToken(value: string): boolean {
  return value.startsWith(`${API_TOKEN_PREFIX}_`) && value.length > API_TOKEN_PREFIX.length + 1;
}

/**
 * Constant-time string comparison.
 *
 * Both operands here are hex SHA-256 digests, so they are always the same
 * length and a length mismatch means malformed input rather than a near-miss.
 * `timingSafeEqual` throws on unequal lengths, hence the guard.
 */
export function constantTimeEquals(a: string, b: string): boolean {
  // The type signature says `string`, but this sits on the authentication path
  // and is reached with whatever the database returned. A null column or a
  // shape change must produce a clean "no" here, not a 500 three frames up.
  if (typeof a !== 'string' || typeof b !== 'string') return false;

  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** Hashed before storage so `last_used_ip_hash` is not a location history. */
function hashIp(ip: string): string {
  return createHash('sha256').update(ip, 'utf8').digest('hex');
}

/* -------------------------------------------------------------------------- */
/*  Shapes                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * The columns any read path may return. `tokenHash` is absent by construction
 * rather than by remembering to strip it.
 */
export const API_TOKEN_SUMMARY_COLUMNS = {
  id: apiTokens.id,
  workspaceId: apiTokens.workspaceId,
  userId: apiTokens.userId,
  name: apiTokens.name,
  prefix: apiTokens.prefix,
  scopes: apiTokens.scopes,
  maxRole: apiTokens.maxRole,
  lastUsedAt: apiTokens.lastUsedAt,
  expiresAt: apiTokens.expiresAt,
  revokedAt: apiTokens.revokedAt,
  createdAt: apiTokens.createdAt,
} as const;

export interface ApiTokenSummary {
  id: string;
  workspaceId: string;
  userId: string;
  name: string;
  prefix: string;
  scopes: string[];
  maxRole: 'owner' | 'admin' | 'member' | 'guest' | null;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

/** A verification failure the caller may safely act on. */
export type ApiTokenRejection = 'malformed' | 'unknown' | 'expired' | 'revoked';

export type ApiTokenVerification =
  | { ok: true; token: ApiTokenSummary }
  | { ok: false; reason: ApiTokenRejection };

/** The minimum a stored row must expose for `evaluateApiToken` to judge it. */
export interface StoredApiToken extends ApiTokenSummary {
  tokenHash: string;
}

/* -------------------------------------------------------------------------- */
/*  Create                                                                     */
/* -------------------------------------------------------------------------- */

export const createApiTokenSchema = z.object({
  workspaceId: z.uuid(),
  userId: z.uuid(),
  name: z.string().trim().min(1).max(120),
  /** `null`/absent means "never expires". A past date is rejected. */
  expiresAt: z.date().nullish(),
  scopes: z.array(z.string().min(1)).default([]),
  maxRole: z.enum(['owner', 'admin', 'member', 'guest']).nullish(),
  /** Who minted it — normally the same user, an admin when provisioning. */
  createdById: z.uuid().nullish(),
});

export type CreateApiTokenInput = z.input<typeof createApiTokenSchema>;

export interface CreateApiTokenResult {
  /**
   * The plaintext token. This is the only time it exists outside the client.
   * Do not log it, do not store it, do not put it in an error.
   */
  token: string;
  record: ApiTokenSummary;
}

export async function createApiToken(
  // A transaction as well as a pool handle: the procedure layer mints tokens
  // inside the caller's transaction, so a failed request leaves no credential
  // behind. Nothing here needs a connection of its own.
  db: Database | Transaction,
  input: CreateApiTokenInput,
  now: Date = new Date(),
): Promise<CreateApiTokenResult> {
  const parsed = createApiTokenSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError('VALIDATION_FAILED', 'That API token could not be created.', {
      details: { fieldErrors: parsed.error.flatten().fieldErrors },
    });
  }

  const { expiresAt, ...rest } = parsed.data;
  if (expiresAt && expiresAt.getTime() <= now.getTime()) {
    throw new AppError('VALIDATION_FAILED', 'An API token cannot expire in the past.', {
      details: { field: 'expiresAt' },
    });
  }

  const generated = generateApiToken();

  const [record] = await db
    .insert(apiTokens)
    .values({
      workspaceId: rest.workspaceId,
      userId: rest.userId,
      name: rest.name,
      // Only the digest crosses this boundary.
      tokenHash: generated.tokenHash,
      prefix: generated.prefix,
      scopes: rest.scopes,
      maxRole: rest.maxRole ?? null,
      expiresAt: expiresAt ?? null,
      createdById: rest.createdById ?? rest.userId,
    })
    .returning(API_TOKEN_SUMMARY_COLUMNS);

  if (!record) throw errors.internal('api token insert returned no row');

  return { token: generated.token, record };
}

/* -------------------------------------------------------------------------- */
/*  Verify                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Decide whether a stored row honours a presented token.
 *
 * Split out from the database call so the ordering — hash match, then
 * revocation, then expiry — is testable without a Postgres instance.
 */
export function evaluateApiToken(
  stored: StoredApiToken | undefined,
  presentedHash: string,
  now: Date = new Date(),
): ApiTokenVerification {
  if (!stored) return { ok: false, reason: 'unknown' };
  if (!constantTimeEquals(presentedHash, stored.tokenHash)) {
    return { ok: false, reason: 'unknown' };
  }
  if (stored.revokedAt && stored.revokedAt.getTime() <= now.getTime()) {
    return { ok: false, reason: 'revoked' };
  }
  if (stored.expiresAt && stored.expiresAt.getTime() <= now.getTime()) {
    return { ok: false, reason: 'expired' };
  }

  const { tokenHash: _hash, ...summary } = stored;
  return { ok: true, token: summary };
}

export interface VerifyApiTokenOptions {
  now?: Date;
  /** Recorded as a hash on success, for "where was this token last used". */
  ip?: string;
  /** Set false when the caller only wants to test a token, not spend it. */
  touch?: boolean;
}

/**
 * Resolve a presented token to its record.
 *
 * The lookup is by digest, so the plaintext never reaches the query log. The
 * hash comparison afterwards is redundant against an exact-match index and
 * deliberately kept: it is the guard that survives someone later changing the
 * lookup to a prefix scan.
 */
export async function verifyApiToken(
  db: Database,
  presented: string,
  options: VerifyApiTokenOptions = {},
): Promise<ApiTokenVerification> {
  const { now = new Date(), ip, touch = true } = options;

  if (!looksLikeApiToken(presented)) return { ok: false, reason: 'malformed' };

  const presentedHash = hashApiToken(presented);
  if (presentedHash.length !== HASH_HEX_LENGTH) return { ok: false, reason: 'malformed' };

  // Through a SECURITY DEFINER function, not a plain select. `api_tokens`
  // carries `workspace_id` and therefore a FORCE'd workspace-isolation policy,
  // and this query runs *before* a workspace scope exists — identifying the
  // caller is what it is for. A direct select matched nothing and every token
  // was rejected as invalid. See migration 0002.
  const rows = await db.execute<StoredApiTokenRow>(
    sql`select * from public.sprintwire_api_token_by_hash(${presentedHash})`,
  );

  const result = evaluateApiToken(toStoredToken(rows[0]), presentedHash, now);
  if (result.ok && touch) {
    await touchApiToken(db, result.token.id, { now, ip });
  }
  return result;
}

/** Record that a token was just used. Best-effort metadata, never a gate. */
export async function touchApiToken(
  db: Database,
  tokenId: string,
  options: { now?: Date; ip?: string } = {},
): Promise<void> {
  const { now = new Date(), ip } = options;
  // Same policy, same reason as the lookup above: this runs during
  // authentication, before a scope exists.
  await db.execute(
    sql`select public.sprintwire_touch_api_token(${tokenId}::uuid, ${now.toISOString()}::timestamptz, ${
      ip ? hashIp(ip) : null
    })`,
  );
}

/**
 * The row shape the lookup function returns.
 *
 * Snake case, because it comes back from raw SQL rather than through drizzle's
 * column mapping — and the timestamps arrive as strings or Dates depending on
 * the driver's parsing, so they are normalised rather than trusted.
 */
interface StoredApiTokenRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  user_id: string;
  name: string;
  prefix: string;
  token_hash: string;
  scopes: string[] | null;
  max_role: 'owner' | 'admin' | 'member' | 'guest' | null;
  last_used_at: string | Date | null;
  expires_at: string | Date | null;
  revoked_at: string | Date | null;
  created_at: string | Date;
}

function asDate(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  return value instanceof Date ? value : new Date(value);
}

function toStoredToken(row: StoredApiTokenRow | undefined): StoredApiToken | undefined {
  if (!row) return undefined;
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    name: row.name,
    prefix: row.prefix,
    tokenHash: row.token_hash,
    scopes: row.scopes ?? [],
    maxRole: row.max_role,
    lastUsedAt: asDate(row.last_used_at),
    expiresAt: asDate(row.expires_at),
    revokedAt: asDate(row.revoked_at),
    createdAt: asDate(row.created_at) ?? new Date(0),
  };
}

/* -------------------------------------------------------------------------- */
/*  Manage                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Revoke a token. Irreversible and immediate — the row stays for the audit
 * trail, but `evaluateApiToken` rejects it from this moment on.
 */
export async function revokeApiToken(
  db: Database,
  input: { workspaceId: string; tokenId: string },
  now: Date = new Date(),
): Promise<ApiTokenSummary> {
  const [record] = await db
    .update(apiTokens)
    .set({ revokedAt: now })
    .where(
      and(
        eq(apiTokens.id, input.tokenId),
        eq(apiTokens.workspaceId, input.workspaceId),
        isNull(apiTokens.revokedAt),
      ),
    )
    .returning(API_TOKEN_SUMMARY_COLUMNS);

  // Already revoked and never-existed are the same answer on purpose: an
  // attacker must not learn which token ids are real by probing this endpoint.
  if (!record) throw errors.notFound('API token');
  return record;
}

/** List a user's tokens. Returns metadata only — never a hash, never a secret. */
export async function listApiTokens(
  db: Database,
  input: { workspaceId: string; userId: string },
): Promise<ApiTokenSummary[]> {
  return db
    .select(API_TOKEN_SUMMARY_COLUMNS)
    .from(apiTokens)
    .where(and(eq(apiTokens.workspaceId, input.workspaceId), eq(apiTokens.userId, input.userId)));
}
