/**
 * Reading a provider key back, at the moment it is used.
 *
 * Deliberately not a procedure. Nothing returns a plaintext provider key over
 * the wire — not to the web app, not to an agent, not to the person who typed
 * it in. This function exists so the adapter about to make a request to
 * Anthropic or Ollama can get the credential, and its return value should not
 * outlive that call.
 */

import { type AiProvider, aiKeys, and, desc, eq, isNull } from '@sprintwire/db';
import { errors } from '@sprintwire/shared';

import type { WorkspaceContext } from '../context.js';
import { assertWithinBudget } from './spend.js';

export interface ResolvedProviderKey {
  id: string;
  provider: AiProvider;
  /** The credential itself. Empty for a provider that needs none, e.g. Ollama. */
  key: string;
  /** Base URL, organisation id, deployment name — whatever the adapter needs. */
  config: Record<string, unknown> | null;
  /**
   * Hard monthly cap in USD, or `null` for uncapped. Already enforced by the
   * time a caller sees this — `openProviderKey` refuses rather than returning
   * a credential the workspace may not spend. Returned for display.
   */
  monthlyBudgetUsd: string | null;
}

/**
 * The key this workspace uses for `provider`.
 *
 * Prefers the one marked default, then the most recently added. Revoked keys
 * are never considered — revoking is how an operator stops a leaked credential
 * being used, and it has to take effect on the next call rather than at the
 * next restart.
 */
/**
 * Note that a key was used.
 *
 * Separate from `openProviderKey`, and called *after* the provider request
 * rather than before it. Both statements are in the same transaction, so
 * writing it first would hold a row lock on `ai_keys` across the model round
 * trip — and two turns sharing one key would then run one after the other,
 * each waiting on the other's model latency. Written last, the lock lives for
 * the microseconds before commit.
 */
export async function markKeyUsed(ctx: WorkspaceContext, keyId: string): Promise<void> {
  await ctx.db.update(aiKeys).set({ lastUsedAt: new Date() }).where(eq(aiKeys.id, keyId));
}

export async function openProviderKey(
  ctx: WorkspaceContext,
  provider: AiProvider,
): Promise<ResolvedProviderKey> {
  if (!ctx.secrets) {
    throw errors.internal(
      new Error('ENCRYPTION_MASTER_KEY is not configured; provider keys cannot be opened'),
    );
  }

  const [row] = await ctx.db
    .select({
      id: aiKeys.id,
      provider: aiKeys.provider,
      ciphertext: aiKeys.ciphertext,
      iv: aiKeys.iv,
      authTag: aiKeys.authTag,
      keyVersion: aiKeys.keyVersion,
      config: aiKeys.config,
      monthlyBudgetUsd: aiKeys.monthlyBudgetUsd,
    })
    .from(aiKeys)
    .where(
      and(
        eq(aiKeys.workspaceId, ctx.workspace.id),
        eq(aiKeys.provider, provider),
        isNull(aiKeys.revokedAt),
      ),
    )
    // Default first, then newest. Two keys for one provider is the ordinary
    // state during a rotation, and the one being rotated *to* is the default.
    .orderBy(desc(aiKeys.isDefault), desc(aiKeys.createdAt))
    .limit(1);

  // The typed error the assistant surfaces as "add a key in Settings → AI",
  // rather than a provider failure the user cannot act on.
  if (!row) throw errors.aiKeyMissing();

  // Before the credential is decrypted, not after: a caller that has the key
  // in hand is one `await` away from spending it, and every spending path in
  // the product comes through here. Enforcing at the two call sites instead
  // would leave the third one to whoever adds it.
  await assertWithinBudget(ctx, row);

  const key = ctx.secrets.open(
    { ciphertext: row.ciphertext, iv: row.iv, authTag: row.authTag, keyVersion: row.keyVersion },
    { id: row.id, workspaceId: ctx.workspace.id, provider: row.provider },
  );

  return {
    id: row.id,
    provider: row.provider,
    key,
    config: row.config ?? null,
    monthlyBudgetUsd: row.monthlyBudgetUsd,
  };
}
