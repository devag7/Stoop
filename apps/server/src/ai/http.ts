import { errors } from '@sprintwire/shared';

/**
 * The bit every provider adapter shares: making the request and deciding what a
 * failure means.
 *
 * `fetch` is injected rather than imported so the adapters can be tested
 * without a network. That is not only convenience — the interesting behaviour
 * of an adapter is the shape of the request it builds and what it does with a
 * 401, and neither is observable from a test that has to reach the internet.
 */

export type Fetch = typeof globalThis.fetch;

export interface ProviderCall {
  fetch: Fetch;
  provider: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  signal?: AbortSignal;
}

/**
 * A provider response, or a typed error.
 *
 * The mapping matters because these reach the model as retry feedback and the
 * user as an explanation. "Anthropic did not respond as expected" is the right
 * answer for a 500 and the wrong one for a revoked key, which the user can fix
 * in thirty seconds if told.
 */
export async function callProvider<T>(call: ProviderCall): Promise<T> {
  let response: Response;

  try {
    response = await call.fetch(call.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...call.headers },
      body: JSON.stringify(call.body),
      ...(call.signal ? { signal: call.signal } : {}),
    });
  } catch (cause) {
    // DNS failure, connection refused, or an abort. Ollama not running is the
    // common one, and it is worth saying which host was not reachable — a
    // self-hoster pointing at the wrong port gets no other clue.
    throw errors.aiProvider(`${call.provider} (${hostOf(call.url)})`, cause);
  }

  if (response.ok) return (await response.json()) as T;

  // Read once. The body is the only place a provider says which of several
  // things went wrong, and it is discarded by every generic error handler.
  const detail = await safeText(response);

  if (response.status === 401 || response.status === 403) {
    throw errors.aiProvider(call.provider, new Error(`credential rejected: ${detail}`));
  }

  if (response.status === 429) {
    // The provider's own backoff, when it gives one. Guessing is worse than
    // saying nothing, so the fallback is a minute rather than an invented curve.
    const retryAfter = Number(response.headers.get('retry-after')) || 60;
    throw errors.rateLimited(retryAfter);
  }

  throw errors.aiProvider(call.provider, new Error(`HTTP ${response.status}: ${detail}`));
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * The response body, or a placeholder.
 *
 * A provider that fails mid-response can fail again while being read, and
 * throwing from the error path would replace a useful status code with a
 * stream error.
 */
async function safeText(response: Response): Promise<string> {
  try {
    return (await response.text()).slice(0, 500);
  } catch {
    return '<no body>';
  }
}

/** Trailing slashes turn `${base}/v1/x` into `${base}//v1/x`, which some proxies 404. */
export function baseUrlFrom(config: Record<string, unknown> | null, fallback: string): string {
  const value = config?.baseUrl;
  const base = typeof value === 'string' && value.trim() ? value.trim() : fallback;
  return base.replace(/\/+$/, '');
}
