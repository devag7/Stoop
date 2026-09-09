/**
 * What a turn cost, and whether the workspace may spend it.
 *
 * `ai_keys.monthly_budget_usd` has existed since the first migration and until
 * now nothing read it. The reason it stayed unenforced is that enforcing a cap
 * in *dollars* needs prices, and prices are not ours to know: they differ per
 * provider, per model, per contract, and they change without telling us. A
 * hardcoded table would be wrong for somebody on day one and wrong for
 * everybody within a quarter — the "config that no code reads" failure, run in
 * reverse.
 *
 * So the operator supplies them. Two numbers per key, in the key's own
 * `config`, in the unit every provider publishes: dollars per million tokens.
 * A key with prices has an enforceable cap; a key without prices cannot have a
 * cap at all, and `ai-key.create`/`update` refuse to pretend otherwise rather
 * than storing a number that would never be checked.
 */

import { type AiProvider, aiAuditLog, and, eq, gte, sql } from '@sprintwire/db';
import { errors } from '@sprintwire/shared';

import type { WorkspaceContext } from '../context.js';

/**
 * Where the two numbers live inside `ai_keys.config`.
 *
 * Dollars per million tokens, because that is how Anthropic, OpenAI and
 * OpenRouter all publish them — a per-token price is six leading zeros and
 * invites an order-of-magnitude typo in the one field where that matters.
 */
export const INPUT_PRICE_KEY = 'inputUsdPerMillionTokens';
export const OUTPUT_PRICE_KEY = 'outputUsdPerMillionTokens';

export interface TokenPrices {
  inputUsdPerMillionTokens: number;
  outputUsdPerMillionTokens: number;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

function finitePositive(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return value;
}

/**
 * The prices on a key, or `null` when it has none.
 *
 * Both or neither: a key priced on input alone would produce a cost that is
 * quietly too low, and a cap enforced against a wrong number is worse than no
 * cap, because it reads as working.
 */
export function pricesFrom(config: Record<string, unknown> | null | undefined): TokenPrices | null {
  if (!config) return null;
  const input = finitePositive(config[INPUT_PRICE_KEY]);
  const output = finitePositive(config[OUTPUT_PRICE_KEY]);
  if (input === null || output === null) return null;
  return { inputUsdPerMillionTokens: input, outputUsdPerMillionTokens: output };
}

/**
 * What a turn cost, as a `numeric(12, 6)` string.
 *
 * A string rather than a number because that is what the column takes, and
 * because a float sum of six-decimal costs drifts — the totalling happens in
 * Postgres for the same reason.
 */
export function costOf(usage: TokenUsage, prices: TokenPrices): string {
  const cost =
    (usage.inputTokens / 1_000_000) * prices.inputUsdPerMillionTokens +
    (usage.outputTokens / 1_000_000) * prices.outputUsdPerMillionTokens;
  return cost.toFixed(6);
}

/** First instant of the current calendar month, UTC. */
export function monthStart(now: Date = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/**
 * What this workspace has spent on `provider` since the first of the month.
 *
 * Summed in the database, over rows whose cost is known. Turns recorded before
 * prices were configured have a null cost and are not counted — they cannot
 * be, and inventing a figure for them would make the cap enforce a number
 * nobody can reconcile against a provider invoice.
 *
 * `ai_audit_log_workspace_created_idx` covers the workspace and date
 * predicates; the provider filter is applied on the rows that survive them,
 * which for one month of one workspace is a small set.
 */
export async function spentThisMonth(
  ctx: WorkspaceContext,
  provider: AiProvider,
  now: Date = new Date(),
): Promise<number> {
  const [row] = await ctx.db
    .select({ total: sql<string>`coalesce(sum(${aiAuditLog.costUsd}), 0)` })
    .from(aiAuditLog)
    .where(
      and(
        eq(aiAuditLog.workspaceId, ctx.workspace.id),
        eq(aiAuditLog.provider, provider),
        gte(aiAuditLog.createdAt, monthStart(now)),
      ),
    );

  return Number(row?.total ?? 0);
}

/**
 * Refuse the call if the cap is already met.
 *
 * Checked before the request rather than after, and against the total already
 * spent rather than a prediction of what this turn will cost — the cost of a
 * turn is not knowable until the provider answers, so the choice is to check
 * beforehand against history or to check afterwards, when the money is gone.
 * The consequence is that the last turn of the month may cross the line by one
 * turn's worth. That is the bound: a cap of $20 stops at $20 plus one turn,
 * not at $20 plus a runaway loop.
 *
 * A budget with no prices does not reach here — the router refuses to store
 * that combination — so an unpriced key is genuinely uncapped rather than
 * silently unenforced.
 */
export async function assertWithinBudget(
  ctx: WorkspaceContext,
  key: {
    provider: AiProvider;
    config: Record<string, unknown> | null;
    monthlyBudgetUsd: string | null;
  },
  now: Date = new Date(),
): Promise<void> {
  if (key.monthlyBudgetUsd === null) return;

  const budget = Number(key.monthlyBudgetUsd);
  if (!Number.isFinite(budget) || budget <= 0) return;

  const spent = await spentThisMonth(ctx, key.provider, now);
  if (spent >= budget) throw errors.aiBudgetExhausted(key.provider, spent, budget);
}
