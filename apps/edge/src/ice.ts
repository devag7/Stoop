/**
 * ICE servers for huddles.
 *
 * STUN is free and is enough on most networks. Behind symmetric NAT or a strict
 * corporate firewall only a TURN relay works; Cloudflare's is paid per GB and
 * optional — set `TURN_KEY_ID` and `TURN_KEY_API_TOKEN` to turn it on. Its
 * credentials are short-lived, minted here and cached until halfway through
 * their life.
 */

import type { Env } from "./env.js";

const DEFAULT_STUN = [{ urls: "stun:stun.cloudflare.com:3478" }];
const TURN_TTL_SECONDS = 24 * 60 * 60;

export function createIceProvider(
  env: Env,
  fetchImpl: typeof fetch = fetch,
  now = () => Date.now(),
) {
  let configured: unknown[] = DEFAULT_STUN;
  if (env.ICE_SERVERS) {
    try {
      const parsed = JSON.parse(env.ICE_SERVERS) as unknown;
      if (Array.isArray(parsed)) configured = parsed;
    } catch {
      // A malformed setting falls back to STUN rather than breaking every socket.
    }
  }

  let turn: { servers: unknown[]; refreshAt: number } | null = null;

  async function turnServers(): Promise<unknown[]> {
    if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) return [];
    if (turn && now() < turn.refreshAt) return turn.servers;
    // Not AbortSignal.timeout: its timer runs to the end even after the call has
    // answered, and inside a Durable Object a pending timer stops it from sleeping.
    // This timer is cleared as soon as the answer has been read (same fix as #21).
    const controller = new AbortController();
    const timer = setTimeout(
      () =>
        controller.abort(
          new DOMException(
            "The operation was aborted due to timeout",
            "TimeoutError",
          ),
        ),
      5_000,
    );
    let body: { iceServers?: unknown };
    try {
      const response = await fetchImpl(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ ttl: TURN_TTL_SECONDS }),
          signal: controller.signal,
        },
      );
      if (!response.ok) throw new Error(`TURN credentials: ${response.status}`);
      body = (await response.json()) as { iceServers?: unknown };
    } finally {
      clearTimeout(timer);
    }
    const servers = Array.isArray(body.iceServers)
      ? body.iceServers
      : body.iceServers
        ? [body.iceServers]
        : [];
    turn = { servers, refreshAt: now() + (TURN_TTL_SECONDS * 1000) / 2 };
    return servers;
  }

  return async function iceServers(): Promise<unknown[]> {
    // TURN failing must not stop a huddle on a network where STUN would do.
    const relays = await turnServers().catch(() => []);
    return [...configured, ...relays];
  };
}
