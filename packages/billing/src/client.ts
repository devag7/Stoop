/**
 * The few Razorpay calls billing needs, over plain `fetch`.
 *
 * No SDK: five endpoints do not justify a dependency we cannot audit as easily,
 * and the official SDK is Node-only. Basic auth with the key id and secret; the
 * secret never leaves the server.
 */

import { z } from 'zod';

import { type RazorpaySubscription, razorpaySubscriptionSchema } from './state.js';

const API = 'https://api.razorpay.com/v1';

export class RazorpayError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
  ) {
    super(message);
  }
}

const errorSchema = z.object({
  error: z.object({ code: z.string().optional(), description: z.string().optional() }),
});

const invoiceSchema = z.object({
  id: z.string(),
  status: z.string(),
  amount: z.number().int(),
  currency: z.string(),
  short_url: z.string().nullable().optional(),
  issued_at: z.number().int().nullable().optional(),
  paid_at: z.number().int().nullable().optional(),
});
export type RazorpayInvoice = z.infer<typeof invoiceSchema>;

export interface RazorpayClientOptions {
  keyId: string;
  keySecret: string;
  fetch?: typeof fetch;
}

export interface CreateSubscriptionInput {
  planId: string;
  quantity: number;
  /** How many billing cycles before the subscription ends; Razorpay requires one. */
  totalCount: number;
  /** Echoed back on every webhook — how a webhook finds its workspace. */
  notes: { workspaceId: string; [key: string]: string };
}

export function createRazorpayClient(options: RazorpayClientOptions) {
  const doFetch = options.fetch ?? fetch;
  const authorization = `Basic ${btoa(`${options.keyId}:${options.keySecret}`)}`;

  async function call<T>(
    method: string,
    path: string,
    schema: z.ZodType<T>,
    body?: unknown,
  ): Promise<T> {
    const response = await doFetch(`${API}${path}`, {
      method,
      headers: {
        authorization,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15_000),
    });
    const json: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const parsed = errorSchema.safeParse(json);
      throw new RazorpayError(
        response.status,
        parsed.success ? (parsed.data.error.code ?? null) : null,
        parsed.success && parsed.data.error.description
          ? parsed.data.error.description
          : `Razorpay ${method} ${path} failed (${response.status})`,
      );
    }
    return schema.parse(json);
  }

  const subscriptionWithUrl = razorpaySubscriptionSchema.extend({
    short_url: z.string().nullable().optional(),
  });

  return {
    createSubscription(input: CreateSubscriptionInput) {
      return call('POST', '/subscriptions', subscriptionWithUrl, {
        plan_id: input.planId,
        quantity: input.quantity,
        total_count: input.totalCount,
        customer_notify: 1,
        notes: input.notes,
      });
    },

    fetchSubscription(id: string): Promise<RazorpaySubscription> {
      return call('GET', `/subscriptions/${encodeURIComponent(id)}`, razorpaySubscriptionSchema);
    },

    /** Seats changed: bill the new count from now, prorated by Razorpay. */
    updateQuantity(id: string, quantity: number): Promise<RazorpaySubscription> {
      return call('PATCH', `/subscriptions/${encodeURIComponent(id)}`, razorpaySubscriptionSchema, {
        quantity,
        schedule_change_at: 'now',
      });
    },

    /** At the end of the paid period by default: nobody loses what they paid for. */
    cancel(id: string, atPeriodEnd = true): Promise<RazorpaySubscription> {
      return call(
        'POST',
        `/subscriptions/${encodeURIComponent(id)}/cancel`,
        razorpaySubscriptionSchema,
        {
          cancel_at_cycle_end: atPeriodEnd ? 1 : 0,
        },
      );
    },

    async invoices(subscriptionId: string): Promise<RazorpayInvoice[]> {
      const page = await call(
        'GET',
        `/invoices?subscription_id=${encodeURIComponent(subscriptionId)}&count=50`,
        z.object({ items: z.array(invoiceSchema) }),
      );
      return page.items;
    },
  };
}

export type RazorpayClient = ReturnType<typeof createRazorpayClient>;

/** Billing cycles to ask for: ten years either way. Razorpay needs a number. */
export function totalCountFor(interval: 'monthly' | 'yearly'): number {
  return interval === 'monthly' ? 120 : 10;
}
