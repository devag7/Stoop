import { edition, siteUrl } from '@/lib/edition';
import type { MetadataRoute } from 'next';

export const dynamic = 'force-dynamic';

const PAGES = [
  '',
  '/pricing',
  '/self-host',
  '/contact',
  '/legal/terms',
  '/legal/privacy',
  '/legal/refunds',
  '/legal/shipping',
];

export default function sitemap(): MetadataRoute.Sitemap {
  if (edition() === 'self-host') return [];
  const base = siteUrl();
  return PAGES.map((path) => ({
    url: `${base}${path}`,
    changeFrequency: path === '' ? 'weekly' : 'monthly',
    priority: path === '' ? 1 : path === '/pricing' ? 0.8 : 0.4,
  }));
}
