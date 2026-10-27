import { describe, expect, it } from 'vitest';

import { type RazorpayError, createRazorpayClient, totalCountFor } from './client.js';
import { signForTests, verifyCheckoutSignature, verifyWebhookSignature } from './signature.js';
import {
  FREE,
  GRACE_DAYS,
  type RazorpayEvent,
  type SubscriptionRecord,
  UnknownRazorpayPlanError,
  applyEvent,
  effectivePlan,
  planCatalogFromEnv,
  seatsFor,
} from './state.js';

const ENV = {
  RAZORPAY_PLAN_PRO_MONTHLY: 'plan_proM',
  RAZORPAY_PLAN_PRO_YEARLY: 'plan_proY',
  RAZORPAY_PLAN_BUSINESS_MONTHLY: 'plan_bizM',
  RAZORPAY_PLAN_BUSINESS_YEARLY: 'plan_bizY',
};
const catalog = planCatalogFromEnv(ENV);
const SUB = 'sub_123';
const T0 = Date.UTC(2026, 9, 1) / 1000;
const NOW = new Date(T0 * 1000);
const DAY = 24 * 60 * 60;

function event(
  name: string,
  status: string,
  at: number,
  extra: Partial<{
    id: string;
    plan_id: string;
    quantity: number;
    current_end: number | null;
  }> = {},
): RazorpayEvent {
  return {
    event: name,
    created_at: at,
    payload: {
      subscription: {
        entity: {
          id: extra.id ?? SUB,
          plan_id: extra.plan_id ?? 'plan_proM',
          status,
          quantity: extra.quantity ?? 3,
          current_end: extra.current_end === undefined ? at + 30 * DAY : extra.current_end,
        },
      },
    },
  };
}

const checkingOut: SubscriptionRecord = { ...FREE, razorpaySubscriptionId: SUB, status: 'pending' };

function apply(record: SubscriptionRecord, ...events: RazorpayEvent[]): SubscriptionRecord {
  return events.reduce((current, e) => applyEvent(current, e, catalog, NOW).record, record);
}

describe('signatures', () => {
  it('accepts a webhook signed with the secret over the exact body, and nothing else', async () => {
    const body = '{"event":"subscription.charged"}';
    const signature = await signForTests('whsec', body);
    expect(await verifyWebhookSignature('whsec', body, signature)).toBe(true);
    expect(await verifyWebhookSignature('whsec', `${body} `, signature)).toBe(false);
    expect(await verifyWebhookSignature('other', body, signature)).toBe(false);
    expect(await verifyWebhookSignature('whsec', body, null)).toBe(false);
    expect(await verifyWebhookSignature('whsec', body, 'zz')).toBe(false);
    expect(await verifyWebhookSignature('', body, signature)).toBe(false);
  });

  it('checks the checkout handback as payment|subscription keyed with the API secret', async () => {
    const signature = await signForTests('key_secret', 'pay_1|sub_1');
    expect(
      await verifyCheckoutSignature('key_secret', {
        paymentId: 'pay_1',
        subscriptionId: 'sub_1',
        signature,
      }),
    ).toBe(true);
    expect(
      await verifyCheckoutSignature('key_secret', {
        paymentId: 'pay_1',
        subscriptionId: 'sub_2',
        signature,
      }),
    ).toBe(false);
  });
});

describe('applying Razorpay events', () => {
  it('turns Pro on when the subscription becomes active', () => {
    const record = apply(checkingOut, event('subscription.activated', 'active', T0));
    expect(record).toMatchObject({ plan: 'pro', interval: 'monthly', status: 'active', seats: 3 });
    expect(effectivePlan(record, NOW)).toBe('pro');
  });

  it('keeps the previous plan while a new subscription is only authorised', () => {
    const record = apply(checkingOut, event('subscription.authenticated', 'authenticated', T0));
    expect(record.status).toBe('pending');
    expect(effectivePlan(record, NOW)).toBe('free');
  });

  it('ignores a late, older event — a retry cannot undo a payment', () => {
    const paid = apply(
      checkingOut,
      event('subscription.pending', 'pending', T0),
      event('subscription.charged', 'active', T0 + 60),
    );
    const after = applyEvent(paid, event('subscription.pending', 'pending', T0 + 30), catalog, NOW);
    expect(after).toMatchObject({ applied: false, reason: 'stale' });
    expect(effectivePlan(after.record, NOW)).toBe('pro');
  });

  it('ignores events for a subscription the workspace has replaced', () => {
    const business = apply(
      { ...checkingOut, razorpaySubscriptionId: 'sub_new' },
      event('subscription.activated', 'active', T0, { id: 'sub_new', plan_id: 'plan_bizY' }),
    );
    const outcome = applyEvent(
      business,
      event('subscription.cancelled', 'cancelled', T0 + 10, { id: SUB }),
      catalog,
      NOW,
    );
    expect(outcome).toMatchObject({ applied: false, reason: 'other-subscription' });
    expect(effectivePlan(outcome.record, NOW)).toBe('business');
  });

  it(`gives ${GRACE_DAYS} days of grace after a failed charge, then behaves as Free`, () => {
    const failed = apply(
      checkingOut,
      event('subscription.activated', 'active', T0),
      event('subscription.halted', 'halted', T0 + 100),
    );
    expect(failed.status).toBe('past_due');
    expect(effectivePlan(failed, new Date((T0 + (GRACE_DAYS - 1) * DAY) * 1000))).toBe('pro');
    expect(effectivePlan(failed, new Date((T0 + (GRACE_DAYS + 1) * DAY) * 1000))).toBe('free');
  });

  it('does not restart the grace clock on every retry', () => {
    const first = apply(checkingOut, event('subscription.pending', 'pending', T0));
    const later = applyEvent(
      first,
      event('subscription.pending', 'pending', T0 + 2 * DAY),
      catalog,
      new Date((T0 + 2 * DAY) * 1000),
    );
    expect(later.record.graceUntil).toEqual(first.graceUntil);
  });

  it('a successful retry ends the grace period', () => {
    const recovered = apply(
      checkingOut,
      event('subscription.pending', 'pending', T0),
      event('subscription.charged', 'active', T0 + DAY),
    );
    expect(recovered).toMatchObject({ status: 'active', graceUntil: null });
  });

  it('keeps paid features until the paid period ends after a cancellation', () => {
    const cancelled = apply(
      checkingOut,
      event('subscription.activated', 'active', T0),
      event('subscription.cancelled', 'cancelled', T0 + DAY, { current_end: T0 + 30 * DAY }),
    );
    expect(effectivePlan(cancelled, new Date((T0 + 29 * DAY) * 1000))).toBe('pro');
    expect(effectivePlan(cancelled, new Date((T0 + 31 * DAY) * 1000))).toBe('free');
  });

  it('follows seat changes', () => {
    const record = apply(
      checkingOut,
      event('subscription.activated', 'active', T0, { quantity: 3 }),
      event('subscription.updated', 'active', T0 + 10, { quantity: 7 }),
    );
    expect(record.seats).toBe(7);
  });

  it('refuses loudly to guess at a plan it does not know', () => {
    expect(() =>
      applyEvent(
        checkingOut,
        event('subscription.activated', 'active', T0, { plan_id: 'plan_mystery' }),
        catalog,
        NOW,
      ),
    ).toThrow(UnknownRazorpayPlanError);
  });

  it('ignores payment-only events', () => {
    const outcome = applyEvent(
      checkingOut,
      { event: 'payment.captured', created_at: T0, payload: {} },
      catalog,
      NOW,
    );
    expect(outcome).toMatchObject({ applied: false, reason: 'not-a-subscription-event' });
  });

  it('ends a completed subscription on Free', () => {
    const record = apply(
      checkingOut,
      event('subscription.activated', 'active', T0),
      event('subscription.completed', 'completed', T0 + DAY),
    );
    expect(effectivePlan(record, NOW)).toBe('free');
  });

  it('bills at least one seat', () => {
    expect(seatsFor(0)).toBe(1);
    expect(seatsFor(12)).toBe(12);
  });
});

describe('plan catalog', () => {
  it('maps every Razorpay plan both ways', () => {
    expect(catalog.resolve('plan_bizY')).toEqual({ plan: 'business', interval: 'yearly' });
    expect(catalog.razorpayPlanFor('pro', 'monthly')).toBe('plan_proM');
    expect(catalog.resolve('plan_nope')).toBeNull();
  });

  it('refuses missing or duplicated plan ids', () => {
    expect(() => planCatalogFromEnv({ ...ENV, RAZORPAY_PLAN_PRO_YEARLY: undefined })).toThrow();
    expect(() => planCatalogFromEnv({ ...ENV, RAZORPAY_PLAN_PRO_YEARLY: 'plan_proM' })).toThrow(
      /twice/,
    );
  });
});

describe('Razorpay client', () => {
  function recorder(status: number, body: unknown) {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const fakeFetch: typeof fetch = async (url, init) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify(body), { status });
    };
    return { calls, fakeFetch };
  }

  it('creates a subscription with basic auth, seats and the workspace in notes', async () => {
    const { calls, fakeFetch } = recorder(200, {
      id: 'sub_1',
      plan_id: 'plan_proM',
      status: 'created',
      quantity: 4,
      short_url: 'https://rzp.io/x',
    });
    const client = createRazorpayClient({ keyId: 'rzp_test_k', keySecret: 's', fetch: fakeFetch });
    const created = await client.createSubscription({
      planId: 'plan_proM',
      quantity: 4,
      totalCount: totalCountFor('monthly'),
      notes: { workspaceId: 'ws-1' },
    });
    expect(created.id).toBe('sub_1');
    const [call] = calls;
    expect(call?.url).toBe('https://api.razorpay.com/v1/subscriptions');
    expect(new Headers(call?.init?.headers).get('authorization')).toBe(
      `Basic ${btoa('rzp_test_k:s')}`,
    );
    expect(JSON.parse(String(call?.init?.body))).toMatchObject({
      plan_id: 'plan_proM',
      quantity: 4,
      total_count: 120,
      notes: { workspaceId: 'ws-1' },
    });
  });

  it('surfaces Razorpay’s own error description', async () => {
    const { fakeFetch } = recorder(400, {
      error: { code: 'BAD_REQUEST_ERROR', description: 'The quantity must be at least 1' },
    });
    const client = createRazorpayClient({ keyId: 'k', keySecret: 's', fetch: fakeFetch });
    await expect(client.updateQuantity('sub_1', 0)).rejects.toMatchObject({
      status: 400,
      code: 'BAD_REQUEST_ERROR',
      message: 'The quantity must be at least 1',
    } satisfies Partial<RazorpayError>);
  });

  it('cancels at the end of the paid period unless told otherwise', async () => {
    const { calls, fakeFetch } = recorder(200, {
      id: 'sub_1',
      plan_id: 'plan_proM',
      status: 'active',
    });
    const client = createRazorpayClient({ keyId: 'k', keySecret: 's', fetch: fakeFetch });
    await client.cancel('sub_1');
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ cancel_at_cycle_end: 1 });
  });
});
