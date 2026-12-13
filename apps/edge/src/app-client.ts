/**
 * The edge's calls back to the app. Each is signed, and each answer is parsed
 * against the shared contract before it is believed.
 */

import {
  APP_INTERNAL_PATHS,
  type TickResponse,
  authorizeResponseSchema,
  base64UrlDecode,
  base64UrlEncode,
  collabLoadResponseSchema,
  signedFetch,
  tickResponseSchema,
} from '@stoop/realtime';

import type { Env } from './env.js';

export interface Principal {
  uid: string;
  sid: string;
  ws: string;
}

export interface AppClient {
  authorize(principal: Principal, channelId: string): Promise<boolean>;
  loadDocument(principal: Principal, doc: string): Promise<Uint8Array | null>;
  saveDocument(principal: Principal, doc: string, state: Uint8Array): Promise<void>;
  tick(): Promise<TickResponse>;
  /** One small real query in the app's database (the daily keep-awake). */
  keepAwake(): Promise<void>;
}

/**
 * The app client for this Worker's settings. `VERCEL_PROTECTION_BYPASS` is
 * only for an app deployment behind Vercel's login (every URL of an
 * unlaunched project is): without it Vercel answers the edge's calls with its
 * sign-in page.
 */
export function appClientFor(
  env: Pick<Env, 'API_ORIGIN' | 'EDGE_INTERNAL_KEY' | 'VERCEL_PROTECTION_BYPASS'>,
): AppClient {
  return createAppClient({
    apiOrigin: env.API_ORIGIN,
    secret: env.EDGE_INTERNAL_KEY,
    ...(env.VERCEL_PROTECTION_BYPASS ? { bypass: env.VERCEL_PROTECTION_BYPASS } : {}),
  });
}

export function createAppClient(
  config: { apiOrigin: string; secret: string; bypass?: string },
  fetchImpl: typeof fetch = fetch,
): AppClient {
  const url = (path: string) => new URL(path, config.apiOrigin).toString();

  async function call(path: string, body: unknown, timeoutMs: number): Promise<unknown> {
    const response = await signedFetch(config.secret, url(path), body, {
      fetch: fetchImpl,
      timeoutMs,
      ...(config.bypass ? { headers: { 'x-vercel-protection-bypass': config.bypass } } : {}),
    });
    if (!response.ok) throw new Error(`app ${path} answered ${response.status}`);
    return response.json();
  }

  return {
    async authorize(principal, channelId) {
      const answer = authorizeResponseSchema.parse(
        await call(APP_INTERNAL_PATHS.authorize, { ...principal, channelId }, 5_000),
      );
      return answer.allowed;
    },
    async loadDocument(principal, doc) {
      const answer = collabLoadResponseSchema.parse(
        await call(APP_INTERNAL_PATHS.collabLoad, { ...principal, doc }, 10_000),
      );
      return answer.state ? base64UrlDecode(answer.state) : null;
    },
    async saveDocument(principal, doc, state) {
      await call(
        APP_INTERNAL_PATHS.collabSave,
        { ...principal, doc, state: base64UrlEncode(state) },
        15_000,
      );
    },
    async keepAwake() {
      await call(APP_INTERNAL_PATHS.keepAwake, {}, 20_000);
    },
    async tick() {
      // A pass is allowed most of the app's 300-second budget.
      return tickResponseSchema.parse(await call(APP_INTERNAL_PATHS.tick, {}, 290_000));
    },
  };
}
