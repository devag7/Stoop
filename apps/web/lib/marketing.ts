import { type Currency, PLANS, PRICES, type PlanId, monthlyEquivalent } from '@stoop/shared/plans';

/**
 * Facts the public pages state, kept in one place so a price or an address is
 * changed once.
 */

export const CONTACT_EMAIL = 'stoop@devshipit.com';
export const OPERATOR = 'Dev Agarwalla (devshipit)';
/**
 * The postal address the contact page and the legal pages print. Razorpay's
 * activation review expects one on the contact page. Left empty until the owner
 * supplies the real address — an invented one would be worse than none.
 */
export const POSTAL_ADDRESS: string | null = null;
/** When the legal pages were last changed. Update it with the text. */
export const LEGAL_UPDATED = '24 December 2026';

/**
 * Slack's published plans, per person per month, as stated on
 * slack.com/pricing on the date below. The landing page and the comparison
 * page print that date beside every Slack figure; re-check the page and update
 * the date together.
 */
export const SLACK_PRICES = {
  checkedOn: 'October 2026',
  pro: 8.75,
  proYearly: 7.25,
  businessPlus: 18,
  businessPlusYearly: 15,
} as const;

/** Other facts from slack.com/pricing, same date. */
export const SLACK_FACTS = {
  freeHistoryDays: 90,
  /** "Free Slack deletes data after 1 year." */
  freeDeletesAfterYears: 1,
  freeApps: 10,
  appDirectory: '2,600',
  connectOrgs: 250,
} as const;

/** How much less Stoop costs than the matching Slack plan, monthly billing, in whole percent. */
export function savingAgainstSlack(plan: 'pro' | 'business'): number {
  const slack = plan === 'pro' ? SLACK_PRICES.pro : SLACK_PRICES.businessPlus;
  const stoop = PRICES[plan].USD.monthly / 100;
  return Math.round(((slack - stoop) / slack) * 100);
}

/** "$4", "₹349", "$3.20" — whole amounts without decimals. */
export function formatPrice(minor: number, currency: Currency): string {
  const major = minor / 100;
  const symbol = currency === 'INR' ? '₹' : '$';
  const digits = Number.isInteger(major) ? 0 : 2;
  return `${symbol}${major.toLocaleString(currency === 'INR' ? 'en-IN' : 'en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

/** Per person per month for a paid plan, monthly or yearly billing. */
export function perPersonMonthly(
  plan: Exclude<PlanId, 'free'>,
  currency: Currency,
  yearly: boolean,
): string {
  return formatPrice(monthlyEquivalent(plan, yearly ? 'yearly' : 'monthly', currency), currency);
}

export function planName(plan: PlanId): string {
  return PLANS[plan].name;
}

export { PLANS, PRICES };
