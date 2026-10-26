/**
 * Plans and what each one allows — the single source of truth.
 *
 * Every limit the product enforces is read from here: the procedure layer
 * checks history, storage, workflows and docs against it; the edge checks
 * huddle size against the plan carried in a socket's ticket; the pricing page
 * renders from it. A limit that lived anywhere else would drift from the page
 * that sells it.
 *
 * The self-hosted edition has no billing and no limits. Its code is the same
 * Apache-2.0 code; nothing here could stop someone removing a limit from their
 * own copy, and pretending otherwise would only annoy the people we most want
 * running it.
 */

export const PLAN_IDS = ['free', 'pro', 'business'] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export const BILLING_INTERVALS = ['monthly', 'yearly'] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];

export const CURRENCIES = ['INR', 'USD'] as const;
export type Currency = (typeof CURRENCIES)[number];

/** `cloud` is the hosted product; `self-host` is the free edition people run themselves. */
export type Edition = 'cloud' | 'self-host';

const GB = 1024 ** 3;

export interface Entitlements {
  /** How far back messages and search can see. `null` is forever. Nothing is deleted. */
  historyDays: number | null;
  /** People in one huddle. The peer-to-peer mesh tops out at six. */
  huddleParticipants: number;
  /** Total file storage for the workspace, before multiplying by seats where `perSeat`. */
  storage: { bytes: number; perSeat: boolean };
  /** `null` is unlimited. */
  maxWorkflows: number | null;
  maxDocs: number | null;
  guests: boolean;
  scheduledAgents: boolean;
  auditLog: boolean;
  dataExport: boolean;
  /** Roles beyond owner / admin / member. */
  customRoles: boolean;
  prioritySupport: boolean;
}

const UNLIMITED: Entitlements = {
  historyDays: null,
  huddleParticipants: 6,
  storage: { bytes: Number.POSITIVE_INFINITY, perSeat: false },
  maxWorkflows: null,
  maxDocs: null,
  guests: true,
  scheduledAgents: true,
  auditLog: true,
  dataExport: true,
  customRoles: true,
  prioritySupport: false,
};

export const PLANS: Record<PlanId, { name: string; tagline: string; entitlements: Entitlements }> =
  {
    free: {
      name: 'Free',
      tagline: 'For small teams trying it out',
      entitlements: {
        historyDays: 90,
        huddleParticipants: 2,
        storage: { bytes: 5 * GB, perSeat: false },
        maxWorkflows: 3,
        maxDocs: 10,
        guests: false,
        scheduledAgents: false,
        auditLog: false,
        dataExport: false,
        customRoles: false,
        prioritySupport: false,
      },
    },
    pro: {
      name: 'Pro',
      tagline: 'For teams that live in chat',
      entitlements: {
        historyDays: null,
        huddleParticipants: 6,
        storage: { bytes: 10 * GB, perSeat: true },
        maxWorkflows: null,
        maxDocs: null,
        guests: true,
        scheduledAgents: false,
        auditLog: false,
        dataExport: false,
        customRoles: false,
        prioritySupport: false,
      },
    },
    business: {
      name: 'Business',
      tagline: 'For companies that need control',
      entitlements: {
        historyDays: null,
        huddleParticipants: 6,
        storage: { bytes: 20 * GB, perSeat: true },
        maxWorkflows: null,
        maxDocs: null,
        guests: true,
        scheduledAgents: true,
        auditLog: true,
        dataExport: true,
        customRoles: true,
        prioritySupport: true,
      },
    },
  };

/**
 * Price per person, in the currency's minor unit (paise, cents).
 *
 * Yearly is 20% off, billed once a year. Amounts are whole minor units so they
 * can be compared to what Razorpay reports without floating point.
 */
export const PRICES: Record<
  Exclude<PlanId, 'free'>,
  Record<Currency, { monthly: number; yearly: number }>
> = {
  pro: {
    INR: { monthly: 349_00, yearly: 3_350_00 },
    USD: { monthly: 4_00, yearly: 38_40 },
  },
  business: {
    INR: { monthly: 699_00, yearly: 6_710_00 },
    USD: { monthly: 8_00, yearly: 76_80 },
  },
};

export function isPlanId(value: unknown): value is PlanId {
  return typeof value === 'string' && (PLAN_IDS as readonly string[]).includes(value);
}

export function entitlementsFor(plan: PlanId, edition: Edition): Entitlements {
  return edition === 'self-host' ? UNLIMITED : PLANS[plan].entitlements;
}

/** The oldest moment a workspace on this plan can see, or `null` for no limit. */
export function historyCutoff(entitlements: Entitlements, now: Date): Date | null {
  if (entitlements.historyDays === null) return null;
  return new Date(now.getTime() - entitlements.historyDays * 24 * 60 * 60 * 1000);
}

/** Total storage for the workspace in bytes. Seats below one count as one. */
export function storageLimit(entitlements: Entitlements, seats: number): number {
  const { bytes, perSeat } = entitlements.storage;
  return perSeat ? bytes * Math.max(1, Math.floor(seats)) : bytes;
}

export type CountedLimit = 'maxWorkflows' | 'maxDocs';

/** Whether one more of these may be created, given how many exist. */
export function withinLimit(
  entitlements: Entitlements,
  limit: CountedLimit,
  existing: number,
): boolean {
  const max = entitlements[limit];
  return max === null || existing < max;
}

/** Whether one more person may join a huddle that already has `people` in it. */
export function huddleHasRoom(entitlements: Entitlements, people: number): boolean {
  return people < entitlements.huddleParticipants;
}

/** What a workspace pays per billing period, in minor units. */
export function priceFor(
  plan: PlanId,
  interval: BillingInterval,
  currency: Currency,
  seats: number,
): number {
  if (plan === 'free') return 0;
  return PRICES[plan][currency][interval] * Math.max(1, Math.floor(seats));
}

/** The same price expressed per person per month, for the pricing page. */
export function monthlyEquivalent(
  plan: PlanId,
  interval: BillingInterval,
  currency: Currency,
): number {
  if (plan === 'free') return 0;
  const price = PRICES[plan][currency][interval];
  return interval === 'yearly' ? Math.round(price / 12) : price;
}
