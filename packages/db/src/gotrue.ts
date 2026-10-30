import { createHmac } from 'node:crypto';

/**
 * A small client for GoTrue's admin API (Supabase Auth).
 *
 * Raw `fetch`, no SDK, the same choice as the AI adapters: five endpoints we
 * can read in full rather than a client library between us and a request we
 * need to reason about. It lives in `@stoop/db` so the seed and `@stoop/auth`
 * can both use it without a dependency cycle.
 *
 * Every call carries a service-role token. Self-host mints one from the shared
 * JWT secret (`serviceRoleToken`); hosted Supabase passes the project's secret
 * key. Either way it is a credential with full power over every account, so it
 * never leaves the server.
 */

export interface GoTrueUser {
  id: string;
  email: string | null;
  email_confirmed_at?: string | null;
  user_metadata?: Record<string, unknown>;
}

export interface CreateUserInput {
  /** A fixed id, for the seed and for tests. Omit to let GoTrue choose. */
  id?: string;
  email: string;
  password?: string;
  /** Mark the address as confirmed, sending no email. */
  emailConfirm?: boolean;
  name?: string;
}

export interface GoTrueAdmin {
  createUser(input: CreateUserInput): Promise<GoTrueUser>;
  updateUser(
    id: string,
    patch: { email?: string; password?: string; emailConfirm?: boolean; name?: string },
  ): Promise<GoTrueUser>;
  getUser(id: string): Promise<GoTrueUser | null>;
  deleteUser(id: string): Promise<void>;
}

/** GoTrue answered with an error. `code` is GoTrue's own, e.g. `email_exists`. */
export class GoTrueError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
  ) {
    super(message);
    this.name = 'GoTrueError';
  }
}

const base64url = (value: string) => Buffer.from(value).toString('base64url');

/**
 * A short-lived HS256 token with `role: service_role`, signed with GoTrue's JWT
 * secret. Self-host only: hosted Supabase signs with keys we never hold.
 */
export function serviceRoleToken(secret: string, ttlSeconds = 300): string {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64url(
    JSON.stringify({ role: 'service_role', iss: 'stoop', iat: now, exp: now + ttlSeconds }),
  );
  const signature = createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}

export function createGoTrueAdmin(options: {
  /** GoTrue's own address, e.g. `http://auth:9999` (no `/auth/v1`). */
  url: string;
  /** Returns the bearer token for each call, so a minted one never goes stale. */
  token: () => string;
  /**
   * Hosted Supabase only: the project key, sent as `apikey` as its gateway
   * requires. A self-hosted GoTrue has no gateway and ignores it.
   */
  apikey?: string;
  fetch?: typeof fetch;
}): GoTrueAdmin {
  const base = options.url.replace(/\/+$/, '');
  const doFetch = options.fetch ?? fetch;

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await doFetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${options.token()}`,
        ...(options.apikey ? { apikey: options.apikey } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (!response.ok) {
      const code = typeof json.error_code === 'string' ? json.error_code : null;
      const message =
        (typeof json.msg === 'string' && json.msg) ||
        (typeof json.message === 'string' && json.message) ||
        `GoTrue answered ${response.status}`;
      throw new GoTrueError(response.status, code, message);
    }
    return json as T;
  }

  return {
    createUser(input) {
      return call<GoTrueUser>('POST', '/admin/users', {
        ...(input.id ? { id: input.id } : {}),
        email: input.email,
        ...(input.password ? { password: input.password } : {}),
        email_confirm: input.emailConfirm ?? false,
        ...(input.name ? { user_metadata: { name: input.name } } : {}),
      });
    },
    updateUser(id, patch) {
      return call<GoTrueUser>('PUT', `/admin/users/${encodeURIComponent(id)}`, {
        ...(patch.email ? { email: patch.email } : {}),
        ...(patch.password ? { password: patch.password } : {}),
        ...(patch.emailConfirm !== undefined ? { email_confirm: patch.emailConfirm } : {}),
        ...(patch.name ? { user_metadata: { name: patch.name } } : {}),
      });
    },
    async getUser(id) {
      try {
        return await call<GoTrueUser>('GET', `/admin/users/${encodeURIComponent(id)}`);
      } catch (error) {
        if (error instanceof GoTrueError && error.status === 404) return null;
        throw error;
      }
    },
    async deleteUser(id) {
      await call<unknown>('DELETE', `/admin/users/${encodeURIComponent(id)}`);
    },
  };
}
