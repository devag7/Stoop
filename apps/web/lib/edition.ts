import type { Edition } from '@stoop/shared/plans';

/**
 * Which product this server is: the hosted one at stoop.devshipit.com, or a
 * self-hosted install.
 *
 * Only the hosted edition has a landing page, pricing and the legal pages a
 * payment provider asks for. A self-hosted install is somebody's own team
 * chat; its root path goes straight to sign-in, and nobody arriving there
 * needs to be sold anything.
 *
 * Read at request time, never baked in at build time: one container image
 * serves both editions, chosen by `STOOP_EDITION` where it runs. Self-host is
 * the default, so an install that never heard of this variable behaves exactly
 * as it always did.
 */
export function edition(env: Record<string, string | undefined> = process.env): Edition {
  return env.STOOP_EDITION === 'cloud' ? 'cloud' : 'self-host';
}

/** The public address of the hosted product, for canonical links and the sitemap. */
export function siteUrl(env: Record<string, string | undefined> = process.env): string {
  return (env.APP_URL ?? 'https://stoop.devshipit.com').replace(/\/+$/, '');
}
