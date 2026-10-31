/**
 * Where the browser opens its live-update and document sockets, decided per
 * request on the server (like `lib/auth/config.ts`), never baked into the
 * build: one image serves every self-hosted install.
 *
 *   self-hosted: `edgeUrl` null; the sockets go to the app's own origin and
 *   authenticate with the session cookie.
 *   hosted: the edge Worker's address. The Worker is another host and never
 *   sees the cookie, so every socket starts with a short ticket instead.
 */
export interface RealtimeConfig {
  edgeUrl: string | null;
}

export function realtimeConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): RealtimeConfig {
  if (env.STOOP_HOSTED !== 'true') return { edgeUrl: null };
  const raw = env.EDGE_URL?.trim();
  if (!raw) return { edgeUrl: null };
  try {
    const url = new URL(raw);
    return { edgeUrl: url.origin };
  } catch {
    return { edgeUrl: null };
  }
}

/** `https://rt.example.com` → `wss://rt.example.com`. */
export function socketOrigin(origin: string): string {
  return origin.replace(/^http/, 'ws');
}
