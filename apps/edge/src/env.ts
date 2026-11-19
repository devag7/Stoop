import type { DocRoomObject } from './doc/durable.js';
import type { WorkspaceHub } from './hub/durable.js';
import type { Ticker } from './ticker.js';

/**
 * The Worker's bindings and settings.
 *
 * Secrets (`wrangler secret put …`): `EDGE_INTERNAL_KEY`, `TURN_KEY_API_TOKEN`
 * if TURN is used, and `VERCEL_PROTECTION_BYPASS` while the app is behind
 * Vercel's login. Plain vars live in `wrangler.jsonc`.
 */
export interface Env {
  HUB: DurableObjectNamespace<WorkspaceHub>;
  DOCS: DurableObjectNamespace<DocRoomObject>;
  TICKER: DurableObjectNamespace<Ticker>;

  /** Where the web app is served, e.g. `https://app.example.com`. Comma-separated for previews. */
  APP_ORIGIN: string;
  /** Where the app's API answers. Usually the same as `APP_ORIGIN`. */
  API_ORIGIN: string;
  /** HMAC secret shared with the app, ≥ 32 characters. */
  EDGE_INTERNAL_KEY: string;
  /** The app's ticket-signing public key (base64url SPKI). Public: it cannot mint tickets. */
  EDGE_TICKET_PUBLIC_KEY: string;
  /** JSON array of RTCIceServer. Defaults to Cloudflare's public STUN. */
  ICE_SERVERS?: string;
  /** Cloudflare Realtime TURN key, for huddles behind strict NATs. Optional. */
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
  /**
   * Vercel's "Protection Bypass for Automation" secret, sent as
   * `x-vercel-protection-bypass` on calls to the app. Only while the app's
   * deployments are behind Vercel's login; unset once the app is public.
   */
  VERCEL_PROTECTION_BYPASS?: string;
}
