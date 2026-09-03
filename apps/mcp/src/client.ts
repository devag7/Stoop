/**
 * How the MCP server reaches a SprintWire instance.
 *
 * Over HTTP, with an API token — not by importing the router. That is the whole
 * shape of this app: it runs on the user's machine, spawned by Claude Desktop,
 * and the instance it talks to is somewhere else. Everything it does goes
 * through the same procedure layer the web app uses, so an agent over MCP is
 * bounded by exactly what `agentCan` and confirm-before-write allow, without a
 * line of that being restated here.
 *
 * tRPC's HTTP protocol is used directly rather than through `@trpc/client`.
 * Procedure paths here are strings chosen at runtime from the served registry,
 * and the typed client exists to turn compile-time names into calls — it has
 * nothing to offer a caller that does not know the names until it starts.
 */

export interface InstanceOptions {
  /** e.g. `https://sprintwire.example.com`. No trailing slash. */
  baseUrl: string;
  /** A workspace API token, `swk_live…`. */
  token: string;
  workspaceId: string;
}

export interface CallFailure {
  code: string;
  message: string;
  reason?: string;
  fieldErrors?: Record<string, string[]>;
}

export class ProcedureError extends Error {
  readonly failure: CallFailure;
  constructor(failure: CallFailure) {
    super(failure.message);
    this.name = 'ProcedureError';
    this.failure = failure;
  }
}

export interface Instance {
  query<T>(path: string, input: unknown): Promise<T>;
  mutate<T>(path: string, input: unknown): Promise<T>;
  tools(): Promise<{ workspace: { id: string; slug: string; name: string }; tools: McpToolSpec[] }>;
  readonly workspaceId: string;
  readonly baseUrl: string;
}

/** The shape tRPC's `errorFormatter` produces, once unwrapped. */
interface TrpcError {
  message?: string;
  data?: {
    code?: string;
    fieldErrors?: Record<string, string[]>;
    details?: Record<string, unknown>;
  };
}

export interface McpToolSpec {
  name: string;
  path: string;
  description: string;
  inputSchema: Record<string, unknown>;
  mutation: boolean;
  risk: 'low' | 'medium' | 'destructive';
  autoApproved: boolean;
}

export function createInstance(options: InstanceOptions): Instance {
  const base = options.baseUrl.replace(/\/+$/, '');
  const headers = {
    authorization: `Bearer ${options.token}`,
    'content-type': 'application/json',
  };

  /**
   * One tRPC call.
   *
   * superjson is the server's transformer, so a query's input goes in the
   * `input` query parameter wrapped as `{ json: … }` and a mutation's body is
   * the same wrapper. Everything this server sends is plain JSON — no Dates, no
   * Maps — so wrapping is all that is needed and `meta` is never required.
   */
  async function call<T>(path: string, input: unknown, type: 'query' | 'mutation'): Promise<T> {
    const url = new URL(`${base}/api/trpc/${path}`);
    const payload = JSON.stringify({ json: input });

    if (type === 'query') url.searchParams.set('input', payload);

    const response = await fetch(url, {
      method: type === 'query' ? 'GET' : 'POST',
      headers,
      ...(type === 'mutation' ? { body: payload } : {}),
    });

    // superjson wraps *both* sides in `json`, and missing it on the error side
    // fails silently: the fallback message reads like a real one. It cost a
    // debugging session — a 412 that is the whole of confirm-before-write
    // arrived as "the instance answered 412", so the model was told nothing
    // about what to do next.
    const body = (await response.json().catch(() => null)) as {
      result?: { data?: { json?: T } };
      error?: TrpcError & { json?: TrpcError };
    } | null;

    const failure = body?.error?.json ?? body?.error;

    if (!response.ok || failure) {
      const data = failure?.data;
      throw new ProcedureError({
        code: data?.code ?? `HTTP_${response.status}`,
        message: failure?.message ?? `The instance answered ${response.status}.`,
        ...(data?.details?.reason ? { reason: String(data.details.reason) } : {}),
        ...(data?.fieldErrors ? { fieldErrors: data.fieldErrors } : {}),
      });
    }

    return body?.result?.data?.json as T;
  }

  return {
    baseUrl: base,
    workspaceId: options.workspaceId,
    query: (path, input) => call(path, input, 'query'),
    mutate: (path, input) => call(path, input, 'mutation'),

    async tools() {
      const url = new URL(`${base}/api/ai/tools`);
      url.searchParams.set('workspaceId', options.workspaceId);

      const response = await fetch(url, { headers });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error(
          `Could not read the tool list from ${base} (HTTP ${response.status}). ${detail.slice(0, 200)}`,
        );
      }
      return (await response.json()) as Awaited<ReturnType<Instance['tools']>>;
    },
  };
}
