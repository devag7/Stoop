/**
 * Request → actor.
 *
 * Two credentials reach the same shape. A browser presents a Supabase Auth
 * session cookie; Claude Desktop, Claude Code and the REST facade present a
 * personal API token as a bearer header (docs/PROJECT.md §8). All of them resolve to the
 * `Actor` / `Session` pair that `@stoop/api`'s `Context` expects, and from
 * that point on nothing downstream can tell which door the caller came through.
 *
 * The types are imported from `@stoop/shared` rather than restated, so a
 * change to the choke point's context is a compile error here rather than a
 * silent shape drift. The import is type-only and erased at build time — the
 * dependency is one-directional and carries no runtime coupling.
 *
 * Actor kind is always `'human'`. The `'agent'` kind is set by the AI runtime
 * when it constructs a derived context for a tool call; a credential alone
 * never produces an agent, because an agent is a *mode of use* of a human's
 * session, not a separate identity (§7 rule 4).
 */

import { type Database, type Transaction, and, eq, isNull, sql, users } from '@stoop/db';
import type { Actor, RequestInfo, Session } from '@stoop/shared';
import { AppError, RATE_LIMITS, errors } from '@stoop/shared';

import {
  type ApiTokenRejection,
  type ApiTokenSummary,
  looksLikeApiToken,
  verifyApiToken,
} from './api-tokens.js';
import type { SupabaseClaims, SupabaseCookieReader } from './supabase.js';

/* -------------------------------------------------------------------------- */
/*  Rate limiting                                                              */
/* -------------------------------------------------------------------------- */

const WINDOW_MS = 60_000;

/** How many attempts a caller may make. Sync or async, so callers `await` it. */
export interface AttemptLimiter {
  check(
    key: string,
    now?: number,
  ): { allowed: boolean; retryAfter: number } | Promise<{ allowed: boolean; retryAfter: number }>;
}

/**
 * Sliding-window limiter for credential presentation.
 *
 * The sign-in server meters its own routes, but a bearer token, a setup link
 * and an invitation never touch them: without this, guessing any of the three
 * would be an unmetered path into the system. The limit is
 * `AUTH_ATTEMPTS_PER_MINUTE`. In memory: it protects one process, which is
 * what a self-hosted install runs. The hosted app, many short-lived instances,
 * uses a Postgres-backed `AttemptLimiter` instead (`@stoop/server-core`).
 */
export class AuthAttemptLimiter implements AttemptLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly max: number = RATE_LIMITS.authAttemptsPerMinute,
    private readonly windowMs: number = WINDOW_MS,
  ) {}

  /** Records an attempt. Returns `retryAfter` seconds when the caller is over. */
  check(key: string, now: number = Date.now()): { allowed: boolean; retryAfter: number } {
    const cutoff = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((at) => at > cutoff);

    if (recent.length >= this.max) {
      const oldest = recent[0] ?? now;
      this.hits.set(key, recent);
      return {
        allowed: false,
        retryAfter: Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000)),
      };
    }

    recent.push(now);
    this.hits.set(key, recent);
    return { allowed: true, retryAfter: 0 };
  }

  /** Drops windows that have fully aged out. Call from a periodic sweep. */
  prune(now: number = Date.now()): void {
    const cutoff = now - this.windowMs;
    for (const [key, timestamps] of this.hits) {
      const recent = timestamps.filter((at) => at > cutoff);
      if (recent.length === 0) this.hits.delete(key);
      else this.hits.set(key, recent);
    }
  }
}

/* -------------------------------------------------------------------------- */
/*  Resolution                                                                 */
/* -------------------------------------------------------------------------- */

/** Header carrying the approval token from a confirm-before-write preview (§7). */
export const APPROVAL_HEADER = 'x-stoop-approval';

const IP_HEADERS = ['cf-connecting-ip', 'x-real-ip', 'x-forwarded-for'] as const;

export function readClientIp(headers: Headers): string | undefined {
  for (const name of IP_HEADERS) {
    const value = headers.get(name);
    if (!value) continue;
    // `x-forwarded-for` is a chain; the left-most entry is the original client.
    const first = value.split(',')[0]?.trim();
    if (first) return first;
  }
  return undefined;
}

export function readBearerToken(headers: Headers): string | undefined {
  const header = headers.get('authorization');
  if (!header) return undefined;
  const [scheme, ...rest] = header.split(' ');
  if (!scheme || scheme.toLowerCase() !== 'bearer') return undefined;
  const value = rest.join(' ').trim();
  return value.length > 0 ? value : undefined;
}

export function readRequestInfo(headers: Headers): RequestInfo {
  const ip = readClientIp(headers);
  const userAgent = headers.get('user-agent') ?? undefined;
  const approvalToken = headers.get(APPROVAL_HEADER) ?? undefined;
  return {
    ...(ip ? { ip } : {}),
    ...(userAgent ? { userAgent } : {}),
    ...(approvalToken ? { approvalToken } : {}),
  };
}

/** How the caller authenticated. Recorded for audit, never used for authority. */
export type CredentialKind = 'cookie' | 'api_token';

export interface ResolvedActor {
  session: Session | null;
  actor: Actor | null;
  request: RequestInfo;
  credential: CredentialKind | null;
  /** Present only on the token path — carries `scopes` and `maxRole` ceilings. */
  apiToken?: ApiTokenSummary;
}

export interface ResolveActorDeps {
  db: Database;
  /**
   * Supabase Auth: reads and verifies the session cookie. Absent when no
   * sign-in server is configured, and then only API tokens work.
   */
  supabase?: SupabaseCookieReader;
  /**
   * Also ask the database whether that Supabase session is still signed in.
   *
   * Sockets set it. An access token stays valid until it expires, up to an
   * hour after its owner signed out, and a socket opened with it would then
   * run for as long as the tab stays open. An HTTP request carries the cookie
   * again within the hour, so it does not pay for the check.
   */
  requireLiveSession?: boolean;
  limiter?: AttemptLimiter;
  now?: Date;
}

const REJECTION_MESSAGES: Record<ApiTokenRejection, string> = {
  malformed: 'That API token is not in a recognised format.',
  unknown: 'That API token is not valid.',
  expired: 'That API token has expired. Create a new one in Settings → API tokens.',
  revoked: 'That API token was revoked.',
};

/**
 * Resolve a request to the context the procedure layer runs on.
 *
 * An *absent* credential yields nulls — anonymous is a legitimate state, and
 * `publicProcedure` serves it. An *invalid* credential throws: silently
 * downgrading a revoked token to anonymous would turn a 401 into a confusing
 * 404 three layers down, and would hide revocation from the person testing it.
 */
export async function resolveActor(
  request: Request,
  deps: ResolveActorDeps,
): Promise<ResolvedActor> {
  const { db, supabase, requireLiveSession = false, limiter, now = new Date() } = deps;
  const headers = request.headers;
  const requestInfo = readRequestInfo(headers);

  const bearer = readBearerToken(headers);
  if (bearer && looksLikeApiToken(bearer)) {
    return resolveApiToken(bearer, { db, limiter, now, requestInfo });
  }

  if (supabase) {
    const claims = await supabase(headers);
    const person = claims ? await supabasePerson(db, claims, requireLiveSession) : null;
    if (person) {
      return {
        session: {
          userId: person.id,
          email: person.email,
          ...(claims ? { sessionId: claims.sessionId } : {}),
        },
        actor: { kind: 'human', userId: person.id },
        request: requestInfo,
        credential: 'cookie',
      };
    }
  }

  return { session: null, actor: null, request: requestInfo, credential: null };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The person an edge ticket names, if they are still signed in.
 *
 * The hosted edge calls the app back as a ticket's holder (`uid` and `sid`
 * from the ticket it verified). This is the same check a self-hosted socket
 * gets on upgrade: the account exists, is not deleted, and that sign-in
 * session has not ended. Null otherwise, and the caller answers as if the
 * person were nobody.
 */
export async function resolveTicketPrincipal(
  db: Database | Transaction,
  principal: { uid: string; sid: string },
): Promise<{ session: Session; actor: Actor } | null> {
  if (!UUID.test(principal.uid)) return null;
  const person = await supabasePerson(
    db,
    { userId: principal.uid.toLowerCase(), sessionId: principal.sid, email: null },
    true,
  );
  if (!person) return null;
  return {
    session: { userId: person.id, email: person.email, sessionId: principal.sid },
    actor: { kind: 'human', userId: person.id },
  };
}

/**
 * The profile behind a verified Supabase token, or null.
 *
 * Read from `users` rather than taken from the token's claims: the address in
 * a token is the one it had when it was issued, and a deleted account's token
 * stays valid until it expires. The profile is what the rest of the system
 * calls this person, and its absence means they are gone.
 */
async function supabasePerson(
  db: Database | Transaction,
  claims: SupabaseClaims,
  requireLiveSession: boolean,
): Promise<{ id: string; email: string } | null> {
  const [person] = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(and(eq(users.id, claims.userId), isNull(users.deletedAt)))
    .limit(1);
  if (!person) return null;

  if (requireLiveSession) {
    if (!UUID.test(claims.sessionId)) return null;
    const [row] = await db.execute<{ alive: boolean }>(
      sql`select public.stoop_auth_session_alive(${claims.sessionId}::uuid, ${claims.userId}::uuid) as alive`,
    );
    if (row?.alive !== true) return null;
  }

  return person;
}

async function resolveApiToken(
  presented: string,
  context: {
    db: Database;
    limiter: AttemptLimiter | undefined;
    now: Date;
    requestInfo: RequestInfo;
  },
): Promise<ResolvedActor> {
  const { db, limiter, now, requestInfo } = context;

  if (limiter) {
    // Keyed on the client address, not the token: keying on the credential
    // would let an attacker sidestep the limit by varying their guesses.
    const key = `api_token:${requestInfo.ip ?? 'unknown'}`;
    const verdict = await limiter.check(key, now.getTime());
    if (!verdict.allowed) throw errors.rateLimited(verdict.retryAfter);
  }

  const verification = await verifyApiToken(db, presented, {
    now,
    ...(requestInfo.ip ? { ip: requestInfo.ip } : {}),
  });

  if (!verification.ok) {
    // The reason is safe to disclose: the holder of a revoked or expired token
    // already knows the secret, and "invalid" alone sends them to support.
    throw new AppError('UNAUTHENTICATED', REJECTION_MESSAGES[verification.reason]);
  }

  const token = verification.token;

  const [user] = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(and(eq(users.id, token.userId), isNull(users.deletedAt)))
    .limit(1);

  if (!user) {
    throw new AppError('UNAUTHENTICATED', 'The account behind that API token no longer exists.');
  }

  return {
    session: {
      userId: user.id,
      email: user.email,
      // A token is minted against one workspace and can never reach another.
      activeWorkspaceId: token.workspaceId,
    },
    /**
     * An API token acts as an agent, never as a person.
     *
     * This said `human` until Phase 4, which meant the credential documented in
     * §8 as Claude's — held in a config file, used with nobody watching — was
     * exempt from both halves of the agent model. `agentCan` never applied, so
     * a token for an owner could delete the workspace or mint more tokens; and
     * confirm-before-write never applied, so every mutation ran on first
     * contact. The MCP server was the first thing to use one, and it created a
     * project without asking anybody.
     *
     * A token is non-interactive by definition. Nobody is present to approve
     * anything, which is precisely the situation confirm-before-write exists
     * for. Someone who wants to act as a person has the web app.
     *
     * `origin` is deliberately not set: a token cannot tell whether it is being
     * used by Claude, a shell script or a webhook, and guessing would put a
     * false answer in the audit log's "what caused this write?" column.
     */
    actor: { kind: 'agent', userId: user.id },
    request: requestInfo,
    credential: 'api_token',
    apiToken: token,
  };
}
