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
export const LEGAL_UPDATED = '27 October 2026';

/**
 * Slack's list prices, per person per month, billed monthly, as published on
 * slack.com/pricing. Checked on the date below; the landing page prints that
 * date beside the comparison, and it should be re-checked before it changes.
 */
export const SLACK_PRICES = {
  checkedOn: 'October 2026',
  pro: 8.75,
  businessPlus: 18,
} as const;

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
