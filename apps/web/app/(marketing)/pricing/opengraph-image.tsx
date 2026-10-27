import { OG_CONTENT_TYPE, OG_SIZE, renderOgImage } from '@/components/marketing/og-image';
import { SLACK_PRICES, perPersonMonthly } from '@/lib/marketing';

export const alt = 'Stoop pricing: Free, Pro and Business per person per month';
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

/** The link preview for /pricing: the two prices, against Slack's. */
export default function PricingOpengraphImage() {
  return renderOgImage({
    eyebrow: 'Pricing',
    title: `Pro ${perPersonMonthly('pro', 'USD', false)}. Business ${perPersonMonthly('business', 'USD', false)}.`,
    subtitle: `Per person per month, against $${SLACK_PRICES.pro.toFixed(2)} for Slack Pro.`,
  });
}
