import { randomUUID } from 'node:crypto';

import { aiKeys, and, desc, eq, isNull } from '@sprintwire/db';
import { errors } from '@sprintwire/shared';
import { z } from 'zod';

import type { SecretSealer, WorkspaceContext } from '../context.js';
import { INPUT_PRICE_KEY, OUTPUT_PRICE_KEY, pricesFrom } from '../lib/spend.js';
import { router, workspaceProcedure } from '../trpc.js';

/**
 * Bring-your-own provider keys (PROJECT.md §7).
 *
 * None of these procedures carries an `ai` block, and that is not an oversight
 * to be corrected later. They require `ai:manage_keys`, which `AGENT_DENIED`
 * withholds from an agent acting for anyone at all — so exposing them could
 * only ever produce tools that fail, and the tool registry now refuses that
 * shape outright.
 *
 * The plaintext key exists in exactly two places: the argument to `create`, and
 * the return value of `openProviderKey` at the moment a request is made to a
 * provider. It is never in a column, never in a response, and never in a log.
 * The column list below is what enforces the "never in a response" half — every
 * read names its columns, so adding one is a decision somebody has to make
 * rather than something `select *` does on their behalf.
 */

const uuid = z.string().uuid();

const provider = z.enum(['anthropic', 'openai', 'google', 'openrouter', 'ollama', 'azure_openai']);

/**
 * Everything a read may return.
 *
 * `ciphertext`, `iv` and `auth_tag` are absent by construction. Mirrors
 * `API_TOKEN_SUMMARY_COLUMNS` in @sprintwire/auth, for the same reason.
 */
const KEY_SUMMARY_COLUMNS = {
  id: aiKeys.id,
  provider: aiKeys.provider,
  label: aiKeys.label,
  hint: aiKeys.hint,
  config: aiKeys.config,
  isDefault: aiKeys.isDefault,
  monthlyBudgetUsd: aiKeys.monthlyBudgetUsd,
  keyVersion: aiKeys.keyVersion,
  lastUsedAt: aiKeys.lastUsedAt,
  revokedAt: aiKeys.revokedAt,
  createdAt: aiKeys.createdAt,
} as const;

/**
 * The tail of the key, for "which one is this?" in the UI.
 *
 * Four characters, and only ever from the end. A prefix would be worse than
 * useless: provider keys start with a fixed vendor marker, so the first
 * characters identify nothing while looking like they do.
 */
function hintFor(key: string): string | null {
  return key.length >= 4 ? key.slice(-4) : null;
}

/** The sealer, or a refusal. Never a fallback that stores anything in the clear. */
function sealerOf(ctx: WorkspaceContext): SecretSealer {
  if (!ctx.secrets) {
    // Generic to the client on purpose: whether a server is missing a
    // configuration value is not something a caller needs told. The cause is
    // logged, which is where an operator will look.
    throw errors.internal(
      new Error('ENCRYPTION_MASTER_KEY is not configured; provider keys cannot be stored'),
    );
  }
  return ctx.secrets;
}

/**
 * Leave exactly one default per provider.
 *
 * Done as a clearing update rather than a partial unique index because the
 * product wants "make this the default" to succeed, not to conflict — and both
 * statements are in the caller's transaction, so there is never a moment with
 * two defaults or none.
 */
async function clearOtherDefaults(
  ctx: WorkspaceContext,
  providerName: string,
  keepId: string,
): Promise<void> {
  await ctx.db
    .update(aiKeys)
    .set({ isDefault: false })
    .where(
      and(
        eq(aiKeys.workspaceId, ctx.workspace.id),
        eq(aiKeys.provider, providerName as never),
        eq(aiKeys.isDefault, true),
      ),
    );
  await ctx.db
    .update(aiKeys)
    .set({ isDefault: true })
    .where(and(eq(aiKeys.id, keepId), eq(aiKeys.workspaceId, ctx.workspace.id)));
}

/**
 * A cap in dollars needs prices to be a cap at all.
 *
 * `spend.ts` explains why the prices are the operator's to supply. The
 * consequence is here: storing `monthlyBudgetUsd` on a key with no prices
 * would produce a number that is displayed, believed, and never once compared
 * against anything — the exact failure §10 of CONTEXT.md records as "config
 * that no code reads is worse than absent config". So it is refused, and the
 * message says which two fields are missing.
 */
function assertBudgetIsEnforceable(
  budget: number | null | undefined,
  config: Record<string, unknown> | null | undefined,
): void {
  if (budget === null || budget === undefined) return;
  if (pricesFrom(config)) return;

  throw errors.invalid(
    `A monthly budget needs token prices to be enforced. Set \`${INPUT_PRICE_KEY}\` and \`${OUTPUT_PRICE_KEY}\` in this key's configuration — both in US dollars per million tokens, from your provider's pricing page.`,
    { details: { missing: [INPUT_PRICE_KEY, OUTPUT_PRICE_KEY] } },
  );
}

export const aiKeyRouter = router({
  list: workspaceProcedure
    .meta({ permission: 'ai:manage_keys' })
    .input(z.object({ workspaceId: uuid.optional(), includeRevoked: z.boolean().default(false) }))
    .query(async ({ ctx, input }) => {
      const where = [eq(aiKeys.workspaceId, ctx.workspace.id)];
      if (!input.includeRevoked) where.push(isNull(aiKeys.revokedAt));

      return ctx.db
        .select(KEY_SUMMARY_COLUMNS)
        .from(aiKeys)
        .where(and(...where))
        .orderBy(desc(aiKeys.createdAt));
    }),

  create: workspaceProcedure
    .meta({ permission: 'ai:manage_keys' })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        provider,
        label: z.string().trim().min(1).max(64).default('default'),
        /**
         * Empty is allowed, and Ollama is why: a local runtime needs a base URL
         * in `config` and no credential at all. Sealing an empty string keeps
         * one code path instead of a nullable column nothing else would use.
         */
        key: z.string().trim().max(500),
        config: z.record(z.string(), z.unknown()).optional(),
        isDefault: z.boolean().default(false),
        monthlyBudgetUsd: z.number().positive().max(1_000_000).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      assertBudgetIsEnforceable(input.monthlyBudgetUsd, input.config);

      const sealer = sealerOf(ctx);

      // Generated here rather than by the database default, because the id is
      // part of what the ciphertext is bound to and the sealing happens before
      // the insert.
      const id = randomUUID();
      const sealed = sealer.seal(input.key, {
        id,
        workspaceId: ctx.workspace.id,
        provider: input.provider,
      });

      const [created] = await ctx.db
        .insert(aiKeys)
        .values({
          id,
          workspaceId: ctx.workspace.id,
          provider: input.provider,
          label: input.label,
          ciphertext: sealed.ciphertext,
          iv: sealed.iv,
          authTag: sealed.authTag,
          keyVersion: sealed.keyVersion,
          hint: hintFor(input.key),
          ...(input.config ? { config: input.config } : {}),
          isDefault: input.isDefault,
          ...(input.monthlyBudgetUsd !== undefined
            ? { monthlyBudgetUsd: String(input.monthlyBudgetUsd) }
            : {}),
          createdById: ctx.actor.userId,
        })
        .returning(KEY_SUMMARY_COLUMNS);

      if (!created) throw errors.internal('the provider key insert returned no row');
      if (input.isDefault) await clearOtherDefaults(ctx, input.provider, id);

      return created;
    }),

  update: workspaceProcedure
    .meta({ permission: 'ai:manage_keys' })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        label: z.string().trim().min(1).max(64).optional(),
        /** Supply to replace the credential. Absent leaves the stored one alone. */
        key: z.string().trim().max(500).optional(),
        config: z.record(z.string(), z.unknown()).optional(),
        isDefault: z.boolean().optional(),
        monthlyBudgetUsd: z.number().positive().max(1_000_000).nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const [existing] = await ctx.db
        .select({
          id: aiKeys.id,
          provider: aiKeys.provider,
          config: aiKeys.config,
          monthlyBudgetUsd: aiKeys.monthlyBudgetUsd,
        })
        .from(aiKeys)
        .where(and(eq(aiKeys.id, input.id), eq(aiKeys.workspaceId, ctx.workspace.id)));

      if (!existing) throw errors.notFound('provider key');

      // Either field may be absent from this update, so the pair is checked as
      // the row will *end up* — clearing the prices while a budget stands has
      // to be refused just as firmly as adding a budget with no prices.
      const nextConfig = input.config !== undefined ? input.config : existing.config;
      const nextBudget =
        input.monthlyBudgetUsd !== undefined
          ? input.monthlyBudgetUsd
          : existing.monthlyBudgetUsd === null
            ? null
            : Number(existing.monthlyBudgetUsd);
      assertBudgetIsEnforceable(nextBudget, nextConfig);

      const changes: Record<string, unknown> = {};
      if (input.label !== undefined) changes.label = input.label;
      if (input.config !== undefined) changes.config = input.config;
      if (input.isDefault !== undefined) changes.isDefault = input.isDefault;
      if (input.monthlyBudgetUsd !== undefined) {
        changes.monthlyBudgetUsd =
          input.monthlyBudgetUsd === null ? null : String(input.monthlyBudgetUsd);
      }

      if (input.key !== undefined) {
        // Re-sealed against the same id, so the binding still holds. Rotating
        // the credential must also move the hint, or the UI goes on naming the
        // key that is no longer there.
        const sealed = sealerOf(ctx).seal(input.key, {
          id: existing.id,
          workspaceId: ctx.workspace.id,
          provider: existing.provider,
        });
        changes.ciphertext = sealed.ciphertext;
        changes.iv = sealed.iv;
        changes.authTag = sealed.authTag;
        changes.keyVersion = sealed.keyVersion;
        changes.hint = hintFor(input.key);
      }

      const [updated] = await ctx.db
        .update(aiKeys)
        .set(changes)
        .where(and(eq(aiKeys.id, input.id), eq(aiKeys.workspaceId, ctx.workspace.id)))
        .returning(KEY_SUMMARY_COLUMNS);

      if (!updated) throw errors.notFound('provider key');
      if (input.isDefault) await clearOtherDefaults(ctx, existing.provider, existing.id);

      return updated;
    }),

  /**
   * Revoke, not delete.
   *
   * The row records that a key existed, who added it and when it was last used,
   * and that is the trail an operator follows after a credential leaks. Deleting
   * it would destroy the answer to "what was this key doing?" at the moment
   * somebody asks.
   */
  revoke: workspaceProcedure
    .meta({ permission: 'ai:manage_keys' })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      const [revoked] = await ctx.db
        .update(aiKeys)
        .set({ revokedAt: new Date(), isDefault: false })
        .where(
          and(
            eq(aiKeys.id, input.id),
            eq(aiKeys.workspaceId, ctx.workspace.id),
            isNull(aiKeys.revokedAt),
          ),
        )
        .returning(KEY_SUMMARY_COLUMNS);

      if (!revoked) throw errors.notFound('provider key');
      return revoked;
    }),
});

export { KEY_SUMMARY_COLUMNS };
