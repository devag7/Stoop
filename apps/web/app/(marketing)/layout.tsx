import { SiteAnalytics } from '@/components/analytics/SiteAnalytics';
import { VercelAnalytics } from '@/components/analytics/VercelAnalytics';
import { MarketingFooter } from '@/components/marketing/MarketingFooter';
import { MarketingNav } from '@/components/marketing/MarketingNav';
import { measurementId } from '@/lib/analytics';
import { edition } from '@/lib/edition';
import { connection } from 'next/server';
import type { ReactNode } from 'react';

/**
 * The public pages of the hosted product: home, pricing, self-host, contact and
 * the legal pages. On a self-hosted install there are no public pages; the
 * root path is a signpost to sign-in and the rest are not found.
 *
 * The analytics live here and nowhere else, so they cannot reach the app.
 * See `lib/analytics.ts` for the rules.
 */
export default async function MarketingLayout({ children }: { children: ReactNode }) {
  // Decided per request, so one image serves both editions.
  await connection();
  if (edition() === 'self-host') return children;
  // Read where it runs, like the edition: unset means no Google Analytics.
  const googleId = measurementId(process.env.GA_MEASUREMENT_ID);
  return (
    <div className="flex min-h-dvh flex-col bg-canvas">
      <MarketingNav />
      <main className="flex-1">{children}</main>
      <MarketingFooter cookieSettings={googleId !== null} />
      {googleId ? <SiteAnalytics measurementId={googleId} /> : null}
      {/* Vercel serves this script only on its own hosting. */}
      {process.env.VERCEL === '1' ? <VercelAnalytics /> : null}
    </div>
  );
}
