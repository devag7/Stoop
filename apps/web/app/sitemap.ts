import { edition } from '@/lib/edition';
import { PUBLIC_PAGES, absoluteUrl } from '@/lib/site';
import type { MetadataRoute } from 'next';

export const dynamic = 'force-dynamic';

/** Every public page of the hosted product, from `PUBLIC_PAGES`. Empty on self-host. */
export default function sitemap(): MetadataRoute.Sitemap {
  if (edition() === 'self-host') return [];
  return PUBLIC_PAGES.map((page) => ({
    url: absoluteUrl(page.path),
    changeFrequency: page.changeFrequency,
    priority: page.priority,
  }));
}
