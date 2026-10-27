'use client';

import { isMeasuredPath, stripUrl } from '@/lib/analytics';
import { Analytics } from '@vercel/analytics/next';

/**
 * Vercel Web Analytics: cookieless page counts for the public pages only, with
 * the query string and fragment removed. Rendered only on the hosted edition,
 * where Vercel serves the script it loads.
 */
export function VercelAnalytics() {
  return (
    <Analytics
      beforeSend={(event) => {
        const url = stripUrl(event.url);
        if (!url || !isMeasuredPath(new URL(url).pathname)) return null;
        return { ...event, url };
      }}
    />
  );
}
