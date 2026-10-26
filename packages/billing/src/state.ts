/**
 * What plan a workspace is on, derived from what Razorpay tells us.
 *
 * Razorpay delivers webhooks at least once, possibly out of order, and retries
 * failures for a day. So this does not move a state machine one event at a
 * time — it reads the **subscription snapshot** each event carries (Razorpay
 * includes the whole subscription entity) and ignores anything older than the
 * last snapshot applied. A late `pending` arriving after `charged` cannot undo
 * the payment.
 *
 * Only the workspace's current subscription counts. Upgrading from Pro to
 * Business creates a new subscription and cancels the old one; the old one's
 * `cancelled` event must not downgrade anybody.
 *
 * Losing access is never losing data. A failed payment gets seven days of
 * grace; after that the workspace behaves as Free — older history is hidden,
 * not deleted, and comes back the moment someone pays.
 */

import type { BillingInterval, PlanId } from '@sprintwire/shared/plans';
import { z } from 'zod';

export const GRACE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export type SubscriptionStatus =
  /** No subscription: Free. */
  | 'none'
  /** Created or authorised in Razorpay, not yet charged. Plan unchanged. */
  | 'pending'
  | 'active'
  /** A charge failed; Razorpay is retrying. Paid features stay on during grace. */
  | 'past_due'
  /** Cancelled: paid features stay on until the period that was paid for ends. */
  | 'cancelled'
  | 'ended';

export interface SubscriptionRecord {
  plan: PlanId;
  interval: BillingInterval | null;
  seats: number;
  status: SubscriptionStatus;
  razorpaySubscriptionId: string | null;
  currentPeriodEnd: Date | null;
  graceUntil: Date | null;
  /** When the newest snapshot applied was produced, by Razorpay's clock. */
  lastEventAt: Date | null;
}

export const FREE: SubscriptionRecord = {
  plan: 'free',
  interval: null,
  seats: 1,
  status: 'none',
  razorpaySubscriptionId: null,
  currentPeriodEnd: null,
  graceUntil: null,
  lastEventAt: null,
};

/** The parts of Razorpay's subscription entity we read. */
export const razorpaySubscriptionSchema = z.object({
  id: z.string().min(1),
  plan_id: z.string().min(1),
  status: z.string().min(1),
  quantity: z.number().int().nonnegative().optional(),
  current_end: z.number().int().nullable().optional(),
  ended_at: z.number().int().nullable().optional(),
});

/** A Razorpay webhook body. Unknown fields are kept out of our types, not rejected. */
export const razorpayEventSchema = z.object({
  event: z.string().min(1),
  created_at: z.number().int(),
  payload: z.object({
    subscription: z.object({ entity: razorpaySubscriptionSchema }).optional(),
  }),
});

export type RazorpayEvent = z.infer<typeof razorpayEventSchema>;
export type RazorpaySubscription = z.infer<typeof razorpaySubscriptionSchema>;

/** Razorpay plan id → our plan and interval. Built from configuration. */
export interface PlanCatalog {
  resolve(
    razorpayPlanId: string,
  ): { plan: Exclude<PlanId, 'free'>; interval: BillingInterval } | null;
  razorpayPlanFor(plan: Exclude<PlanId, 'free'>, interval: BillingInterval): string;
}

export class UnknownRazorpayPlanError extends Error {
  constructor(readonly razorpayPlanId: string) {
    super(
      `billing: Razorpay plan ${razorpayPlanId} is not one of ours — check the RAZORPAY_PLAN_* settings.`,
    );
  }
}

export type ApplyOutcome =
  | { applied: true; record: SubscriptionRecord }
  | {
      applied: false;
      reason: 'not-a-subscription-event' | 'other-subscription' | 'stale';
      record: SubscriptionRecord;
    };

const toDate = (seconds: number | null | undefined) =>
  typeof seconds === 'number' ? new Date(seconds * 1000) : null;

/**
 * Apply one webhook to a workspace's billing record.
 *
 * `now` is our clock, used only to start a grace period. Ordering uses
 * Razorpay's `created_at`, so retries and reorderings are judged by when
 * Razorpay produced the snapshot, not when it reached us.
 */
export function applyEvent(
  record: SubscriptionRecord,
  event: RazorpayEvent,
  catalog: PlanCatalog,
  now: Date,
): ApplyOutcome {
  const entity = event.payload.subscription?.entity;
  if (!event.event.startsWith('subscription.') || !entity) {
    return { applied: false, reason: 'not-a-subscription-event', record };
  }
  if (record.razorpaySubscriptionId !== entity.id) {
    return { applied: false, reason: 'other-subscription', record };
  }
  const at = new Date(event.created_at * 1000);
  if (record.lastEventAt && at < record.lastEventAt) {
    return { applied: false, reason: 'stale', record };
  }

  const mapped = catalog.resolve(entity.plan_id);
  if (!mapped) throw new UnknownRazorpayPlanError(entity.plan_id);

  const base: SubscriptionRecord = {
    ...record,
    lastEventAt: at,
    seats: entity.quantity ?? record.seats,
    currentPeriodEnd: toDate(entity.current_end) ?? record.currentPeriodEnd,
  };
  const startGrace = () => record.graceUntil ?? new Date(now.getTime() + GRACE_DAYS * DAY_MS);

  switch (entity.status) {
    case 'created':
    case 'authenticated':
      // Nothing has been paid yet; keep whatever plan the workspace has.
      return {
        applied: true,
        record: { ...base, status: record.status === 'none' ? 'pending' : record.status },
      };

    case 'active':
      return {
        applied: true,
        record: {
          ...base,
          plan: mapped.plan,
          interval: mapped.interval,
          status: 'active',
          graceUntil: null,
        },
      };

    case 'pending':
    case 'halted':
      return {
        applied: true,
        record: {
          ...base,
          plan: mapped.plan,
          interval: mapped.interval,
          status: 'past_due',
          graceUntil: startGrace(),
        },
      };

    case 'cancelled':
    case 'paused':
      return {
        applied: true,
        record: {
          ...base,
          plan: mapped.plan,
          interval: mapped.interval,
          status: 'cancelled',
          currentPeriodEnd:
            toDate(entity.current_end) ?? toDate(entity.ended_at) ?? record.currentPeriodEnd,
        },
      };

    case 'completed':
    case 'expired':
      return { applied: true, record: { ...base, status: 'ended' } };

    default:
      // A status Razorpay adds later: record that we saw it, change nothing else.
      return { applied: true, record: base };
  }
}

/** The plan to enforce right now. */
export function effectivePlan(record: SubscriptionRecord, now: Date): PlanId {
  switch (record.status) {
    case 'active':
      return record.plan;
    case 'past_due':
      return record.graceUntil && record.graceUntil > now ? record.plan : 'free';
    case 'cancelled':
      return record.currentPeriodEnd && record.currentPeriodEnd > now ? record.plan : 'free';
    case 'pending':
      // An upgrade that has not been paid for yet: the previous plan, if any.
      return record.plan;
    default:
      return 'free';
  }
}

/** Seats to bill: everyone active in the workspace, never fewer than one. */
export function seatsFor(activeMembers: number): number {
  return Math.max(1, Math.floor(activeMembers));
}

const catalogEnvSchema = z.object({
  RAZORPAY_PLAN_PRO_MONTHLY: z.string().startsWith('plan_'),
  RAZORPAY_PLAN_PRO_YEARLY: z.string().startsWith('plan_'),
  RAZORPAY_PLAN_BUSINESS_MONTHLY: z.string().startsWith('plan_'),
  RAZORPAY_PLAN_BUSINESS_YEARLY: z.string().startsWith('plan_'),
});

/** The four Razorpay plans, created once in the Razorpay dashboard. */
export function planCatalogFromEnv(env: Record<string, string | undefined>): PlanCatalog {
  const parsed = catalogEnvSchema.parse(env);
  const table = {
    pro: { monthly: parsed.RAZORPAY_PLAN_PRO_MONTHLY, yearly: parsed.RAZORPAY_PLAN_PRO_YEARLY },
    business: {
      monthly: parsed.RAZORPAY_PLAN_BUSINESS_MONTHLY,
      yearly: parsed.RAZORPAY_PLAN_BUSINESS_YEARLY,
    },
  } as const;
  const reverse = new Map<string, { plan: Exclude<PlanId, 'free'>; interval: BillingInterval }>();
  for (const plan of ['pro', 'business'] as const) {
    for (const interval of ['monthly', 'yearly'] as const) {
      const id = table[plan][interval];
      if (reverse.has(id)) throw new Error(`billing: Razorpay plan ${id} is configured twice.`);
      reverse.set(id, { plan, interval });
    }
  }
  return {
    resolve: (id) => reverse.get(id) ?? null,
    razorpayPlanFor: (plan, interval) => table[plan][interval],
  };
}
