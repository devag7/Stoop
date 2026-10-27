import { edition, siteUrl } from '@/lib/edition';
import type { MetadataRoute } from 'next';

// Per request: one image serves both editions.
export const dynamic = 'force-dynamic';

/**
 * The hosted product invites search engines to its public pages and keeps them
 * out of the app. A self-hosted install is somebody's private team chat, so it
 * asks every crawler to stay away.
 *
 * AI crawlers are welcome on the public pages, training crawlers included
 * (GPTBot, ClaudeBot, Google-Extended, CCBot and the rest): the owner decided
 * that being known to assistants is worth more than withholding marketing
 * copy. One rule for every agent says that; naming each bot would only make
 * the next new one look excluded. `/agent-markdown` is the internal target of
 * the `.md` rewrites, so crawlers are pointed at the `.md` addresses instead.
 */
export default function robots(): MetadataRoute.Robots {
  if (edition() === 'self-host') {
    return { rules: { userAgent: '*', disallow: '/' } };
  }
  return {
    rules: { userAgent: '*', allow: '/', disallow: ['/w', '/api', '/invite', '/agent-markdown'] },
    sitemap: `${siteUrl()}/sitemap.xml`,
  };
}
