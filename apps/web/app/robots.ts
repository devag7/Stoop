import { edition, siteUrl } from '@/lib/edition';
import type { MetadataRoute } from 'next';

// Per request: one image serves both editions.
export const dynamic = 'force-dynamic';

/**
 * The hosted product invites search engines to its public pages and keeps them
 * out of the app. A self-hosted install is somebody's private team chat, so it
 * asks every crawler to stay away.
 */
export default function robots(): MetadataRoute.Robots {
  if (edition() === 'self-host') {
    return { rules: { userAgent: '*', disallow: '/' } };
  }
  return {
    rules: { userAgent: '*', allow: '/', disallow: ['/w', '/api', '/invite'] },
    sitemap: `${siteUrl()}/sitemap.xml`,
  };
}
