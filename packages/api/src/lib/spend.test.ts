import { AppError } from '@sprintwire/shared';
import { describe, expect, it, vi } from 'vitest';

import type { WorkspaceContext } from '../context.js';
import {
  INPUT_PRICE_KEY,
  OUTPUT_PRICE_KEY,
  assertWithinBudget,
  costOf,
  monthStart,
  pricesFrom,
  spentThisMonth,
} from './spend.js';

/**
 * The spend cap.
 *
 * `monthly_budget_usd` existed for four phases and was read by nothing, which
 * is the failure mode this file exists to prevent recurring: every test here
 * is a way the cap could look enforced while money kept moving. The important
 * ones are the `null` cases — a cost that cannot be computed must not be
 * counted as zero, because zero is a number a cap happily passes.
 */

const PRICED = {
  [INPUT_PRICE_KEY]: 3,
  [OUTPUT_PRICE_KEY]: 15,
};

/** Claude Sonnet's published rates, as the operator would type them. */
const RATES = { inputUsdPerMillionTokens: 3, outputUsdPerMillionTokens: 15 };

describe('pricesFrom', () => {
  it('reads both prices off a key configuration', () => {
    expect(pricesFrom(PRICED)).toEqual({
      inputUsdPerMillionTokens: 3,
      outputUsdPerMillionTokens: 15,
    });
  });

  it('is null when only one of the two is set', () => {
    // Half a price sheet produces a cost that is quietly too low, and a cap
    // enforced against a wrong number is worse than no cap: it reads as working.
    expect(pricesFrom({ [INPUT_PRICE_KEY]: 3 })).toBeNull();
    expect(pricesFrom({ [OUTPUT_PRICE_KEY]: 15 })).toBeNull();
  });

  it('is null for a missing or empty configuration', () => {
    expect(pricesFrom(null)).toBeNull();
    expect(pricesFrom(undefined)).toBeNull();
    expect(pricesFrom({})).toBeNull();
  });

  it('rejects values that are not usable numbers', () => {
    // A price arriving as a string is the shape a form submission has before
    // anybody coerces it, and `'3' / 1e6` is `NaN` propagating into a cost.
    expect(pricesFrom({ [INPUT_PRICE_KEY]: '3', [OUTPUT_PRICE_KEY]: 15 })).toBeNull();
    expect(pricesFrom({ [INPUT_PRICE_KEY]: Number.NaN, [OUTPUT_PRICE_KEY]: 15 })).toBeNull();
    expect(
      pricesFrom({ [INPUT_PRICE_KEY]: Number.POSITIVE_INFINITY, [OUTPUT_PRICE_KEY]: 15 }),
    ).toBeNull();
    expect(pricesFrom({ [INPUT_PRICE_KEY]: -3, [OUTPUT_PRICE_KEY]: 15 })).toBeNull();
  });

  it('allows a genuine zero — a local runtime costs nothing to call', () => {
    expect(pricesFrom({ [INPUT_PRICE_KEY]: 0, [OUTPUT_PRICE_KEY]: 0 })).toEqual({
      inputUsdPerMillionTokens: 0,
      outputUsdPerMillionTokens: 0,
    });
  });
});

describe('costOf', () => {
  it('prices a turn at dollars per million tokens', () => {
    // 200k in at $3/Mtok is $0.60; 50k out at $15/Mtok is $0.75.
    expect(costOf({ inputTokens: 200_000, outputTokens: 50_000 }, RATES)).toBe('1.350000');
  });

  it('keeps six decimals, because a cheap turn is not free', () => {
    // A 300-token exchange rounded to cents is $0.00, and a thousand of them
    // would still be $0.00 against the cap.
    expect(costOf({ inputTokens: 200, outputTokens: 100 }, RATES)).toBe('0.002100');
  });

  it('is zero for a turn that used nothing', () => {
    expect(costOf({ inputTokens: 0, outputTokens: 0 }, RATES)).toBe('0.000000');
  });
});

describe('monthStart', () => {
  it('is the first instant of the calendar month, in UTC', () => {
    expect(monthStart(new Date('2026-09-09T14:32:11.500Z')).toISOString()).toBe(
      '2026-09-01T00:00:00.000Z',
    );
  });

  it('does not walk back into December when the month is January', () => {
    expect(monthStart(new Date('2026-01-03T00:00:00.000Z')).toISOString()).toBe(
      '2026-01-01T00:00:00.000Z',
    );
  });
});

/**
 * A context whose only job is to return one aggregate row, and to record the
 * query it was asked for so the test can prove a query happened at all.
 */
function contextReturning(total: string | null) {
  const limit = vi.fn();
  const where = vi.fn().mockResolvedValue([{ total }]);
  const from = vi.fn(() => ({ where }));
  const select = vi.fn(() => ({ from }));
  return {
    ctx: { workspace: { id: 'w1' }, db: { select } } as unknown as WorkspaceContext,
    select,
    where,
    limit,
  };
}

describe('spentThisMonth', () => {
  it('returns the summed cost as a number', async () => {
    const { ctx } = contextReturning('12.401234');
    await expect(spentThisMonth(ctx, 'anthropic')).resolves.toBeCloseTo(12.401234, 6);
  });

  it('is zero when nothing has been spent', async () => {
    // `coalesce` in the query means this arrives as '0' rather than as null,
    // but a driver that returned null must not become NaN.
    const { ctx } = contextReturning(null);
    await expect(spentThisMonth(ctx, 'anthropic')).resolves.toBe(0);
  });
});

describe('assertWithinBudget', () => {
  const priced = { provider: 'anthropic' as const, config: PRICED };

  it('permits a key with no cap without querying anything', async () => {
    const { ctx, select } = contextReturning('999999');
    await expect(
      assertWithinBudget(ctx, { ...priced, monthlyBudgetUsd: null }),
    ).resolves.toBeUndefined();
    // The uncapped case is every Ollama install and most first-week installs.
    // Charging it a `sum()` over the audit log on every single turn would be a
    // query nobody asked for.
    expect(select).not.toHaveBeenCalled();
  });

  it('permits a turn while there is budget left', async () => {
    const { ctx } = contextReturning('12.40');
    await expect(
      assertWithinBudget(ctx, { ...priced, monthlyBudgetUsd: '20.00' }),
    ).resolves.toBeUndefined();
  });

  it('refuses once the cap is met', async () => {
    const { ctx } = contextReturning('20.00');
    await expect(
      assertWithinBudget(ctx, { ...priced, monthlyBudgetUsd: '20.00' }),
    ).rejects.toMatchObject({ code: 'AI_BUDGET_EXHAUSTED' });
  });

  it('refuses at exactly the cap, not one cent past it', async () => {
    // `>` instead of `>=` here is a cap that permits one more turn at the
    // boundary every month, forever.
    const { ctx } = contextReturning('20.000000');
    await expect(assertWithinBudget(ctx, { ...priced, monthlyBudgetUsd: '20' })).rejects.toThrow(
      AppError,
    );
  });

  it('says what was spent and what the cap is', async () => {
    const { ctx } = contextReturning('24.5');
    const error = await assertWithinBudget(ctx, {
      ...priced,
      monthlyBudgetUsd: '20.00',
    }).catch((thrown: unknown) => thrown as AppError);

    // Whether to raise the cap or wait for the month depends on how far over
    // it is, so both numbers have to reach the caller — including the agent,
    // which gets this back as retry feedback.
    expect(error.details).toMatchObject({ spentUsd: 24.5, budgetUsd: 20 });
    expect(error.message).toContain('$24.50');
    expect(error.message).toContain('$20.00');
  });

  it('treats an unparseable cap as no cap rather than as zero', async () => {
    // A cap that cannot be read must not become the strictest possible cap and
    // lock a workspace out of its own assistant.
    const { ctx } = contextReturning('0');
    await expect(
      assertWithinBudget(ctx, { ...priced, monthlyBudgetUsd: 'not a number' }),
    ).resolves.toBeUndefined();
  });
});
