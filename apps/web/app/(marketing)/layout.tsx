import { MarketingFooter } from '@/components/marketing/MarketingFooter';
import { MarketingNav } from '@/components/marketing/MarketingNav';
import { edition } from '@/lib/edition';
import { connection } from 'next/server';
import type { ReactNode } from 'react';

/**
 * The public pages of the hosted product: home, pricing, self-host, contact and
 * the legal pages. On a self-hosted install there are no public pages; the
 * root path is a signpost to sign-in and the rest are not found.
 */
export default async function MarketingLayout({ children }: { children: ReactNode }) {
  // Decided per request, so one image serves both editions.
  await connection();
  if (edition() === 'self-host') return children;
  return (
    <div className="flex min-h-dvh flex-col bg-canvas">
      <MarketingNav />
      <main className="flex-1">{children}</main>
      <MarketingFooter />
    </div>
  );
}
