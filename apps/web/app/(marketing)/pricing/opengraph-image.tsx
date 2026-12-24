import { OG_CONTENT_TYPE, OG_SIZE, renderOgImage } from '@/components/marketing/og-image';
import { perPersonMonthly } from '@/lib/marketing';

export const alt = 'Stoop pricing: free for now, paid plans not on sale yet';
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

/** The link preview for /pricing: free today, and the planned prices. */
export default function PricingOpengraphImage() {
  return renderOgImage({
    eyebrow: 'Pricing',
    title: 'Free for now.',
    subtitle: `Paid plans are not on sale yet. Pro is planned at ${perPersonMonthly('pro', 'USD', false)} a person a month.`,
  });
}
