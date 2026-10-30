import {
  type AiProvider,
  aiApprovals,
  aiAuditLog,
  aiKeys,
  and,
  desc,
  documents,
  eq,
  isNull,
  messages,
  sql,
} from '@stoop/db';
import { errors } from '@stoop/shared';
import { z } from 'zod';

import type { WorkspaceContext } from '../context.js';
import { findEmbeddingModel, markKeyUsed, openProviderKey } from '../lib/ai-keys.js';
import { APPROVAL_TTL_MS, fingerprintArgs } from '../lib/approvals.js';
import {
  DEFAULT_EMBEDDING_MODEL,
  EMBEDDING_DIMENSIONS,
  assertEmbeddingWidth,
  embeddableText,
} from '../lib/embeddings.js';
import { costOf, pricesFrom } from '../lib/spend.js';
import { router, workspaceProcedure } from '../trpc.js';
import { type SearchHit, semanticHits } from './search.js';

/**
 * Confirm-before-write, as procedures (PROJECT.md §7 rule 3).
 *
 * These are not AI *tools* and none of them carries an `ai` block. They are the
 * protocol by which a tool call gets permission to happen, and exposing them to
 * the model would be handing it the key to its own lock: `approve` is the act
 * that grants authority, so a model able to call it could approve its own
 * proposals and the confirmation step would be theatre.
 *
 * The absence of an `ai` block is also what exempts `propose` from needing an
 * approval itself, which would not terminate. That exemption is a consequence
 * of what these procedures are rather than a special case in the choke point —
 * `requireApproval` gates procedures that declare themselves AI mutations, and
 * these declare nothing.
 */

const uuid = z.string().uuid();

/**
 * The adapter for one request.
 *
 * Built per call and thrown away. Holding one would mean holding a credential,
 * and revoking a leaked key has to take effect on the next request rather than
 * at the next restart.
 */
function client(
  ctx: { ai?: { client: AiGatewayClient } },
  provider: string,
  credential: { key: string; config: Record<string, unknown> | null },
) {
  if (!ctx.ai) throw errors.internal(new Error('no AI gateway is configured on this server'));
  return ctx.ai.client(provider, { key: credential.key, config: credential.config });
}

type AiGatewayClient = NonNullable<WorkspaceContext['ai']>['client'];

/**
 * How long one model call may take before it is abandoned.
 *
 * A provider that hangs used to hold the request (and, on the hosted app, a
 * serverless function capped at 300 seconds) until something else gave up.
 * A minute is long for a single completion and short enough that a scheduled
 * agent's pass still fits the hosted clock's budget most of the time.
 */
export const MODEL_CALL_TIMEOUT_MS = 60_000;

/**
 * The tables that carry an `embedding` column.
 *
 * A table rather than near-identical procedures. Channels are absent
 * because they have no prose — a name and a topic embed to noise, and the
 * keyword arm already matches them.
 */
const EMBEDDABLE = {
  document: {
    table: documents,
    id: documents.id,
    workspaceId: documents.workspaceId,
    deletedAt: documents.deletedAt,
    embedding: documents.embedding,
    primary: documents.title,
    secondary: documents.plaintext,
  },
  message: {
    table: messages,
    id: messages.id,
    workspaceId: messages.workspaceId,
    deletedAt: messages.deletedAt,
    embedding: messages.embedding,
    primary: messages.body,
    secondary: messages.body,
  },
} as const;

const embeddableKind = z.enum(['document', 'message']);

/**
 * Arguments are accepted as an opaque object and stored as sent.
 *
 * Validating them here would mean knowing every procedure's input schema, and
 * that is exactly the duplication `.meta({ ai })` exists to avoid — the real
 * call runs the real Zod schema minutes later, and a proposal that would fail
 * it fails there, with the field errors the agent needs. What matters here is
 * only that what is approved is byte-for-byte what runs, and the fingerprint
 * carries that.
 */
const argsSchema = z.record(z.string(), z.unknown());

/**
 * A message, as the runtime and the adapters both shape it.
 *
 * Loose on purpose. This is a transport for content the adapters already
 * understand, and a stricter schema here would be a second definition of the
 * same thing — the failure mode `.meta({ ai })` exists to avoid.
 */
const contentBlock = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({
    type: z.literal('tool_use'),
    id: z.string(),
    name: z.string(),
    input: z.record(z.string(), z.unknown()),
  }),
  z.object({
    type: z.literal('tool_result'),
    toolUseId: z.string(),
    content: z.string(),
    isError: z.boolean().optional(),
  }),
]);

const message = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.array(contentBlock),
});

const providerName = z.enum([
  'anthropic',
  'openai',
  'google',
  'openrouter',
  'ollama',
  'azure_openai',
]);

export const aiRouter = router({
  /**
   * Record what the agent intends to call, pending a person's approval.
   *
   * The path is not checked against the router. It could be — the registry in
   * Phase 4 stage 2 walks exactly that tree — but a proposal for a path that
   * does not exist is inert: nothing can ever spend it, because spending
   * requires a real call at that path to arrive. Refusing early would be a
   * better error message, not a stronger control, so it waits for the registry
   * rather than growing a second hand-maintained list of procedure names.
   */
  propose: workspaceProcedure
    .meta({ permission: 'ai:use' })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        /** tRPC procedure path, e.g. `message.delete`. */
        path: z.string().trim().min(1).max(200),
        args: argsSchema,
        risk: z.enum(['low', 'medium', 'destructive']),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const expiresAt = new Date(Date.now() + APPROVAL_TTL_MS);

      const [proposal] = await ctx.db
        .insert(aiApprovals)
        .values({
          workspaceId: ctx.workspace.id,
          // The agent acts for exactly one member, and this is the member whose
          // permissions the call will run under. Recording it here is what lets
          // `approve` refuse anybody else — an approval from a second member
          // would launder a permission the first one does not have.
          userId: ctx.actor.userId,
          procedurePath: input.path,
          fingerprint: fingerprintArgs(input.args),
          args: input.args,
          risk: input.risk,
          ...(ctx.actor.runId ? { runId: ctx.actor.runId } : {}),
          expiresAt,
        })
        .returning({ id: aiApprovals.id, expiresAt: aiApprovals.expiresAt });

      if (!proposal) throw errors.internal('the approval insert returned no row');

      return {
        approvalId: proposal.id,
        expiresAt: proposal.expiresAt,
        path: input.path,
        args: input.args,
        risk: input.risk,
      };
    }),

  /** Everything this caller has been asked to approve and has not yet answered. */
  pending: workspaceProcedure
    .meta({ permission: 'ai:use' })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        limit: z.number().int().min(1).max(50).default(20),
      }),
    )
    .query(async ({ ctx, input }) => {
      return ctx.db
        .select({
          id: aiApprovals.id,
          path: aiApprovals.procedurePath,
          args: aiApprovals.args,
          risk: aiApprovals.risk,
          runId: aiApprovals.runId,
          expiresAt: aiApprovals.expiresAt,
          createdAt: aiApprovals.createdAt,
        })
        .from(aiApprovals)
        .where(
          and(
            eq(aiApprovals.workspaceId, ctx.workspace.id),
            eq(aiApprovals.userId, ctx.actor.userId),
            isNull(aiApprovals.approvedAt),
            isNull(aiApprovals.consumedAt),
            sql`${aiApprovals.expiresAt} > now()`,
          ),
        )
        .orderBy(desc(aiApprovals.createdAt))
        .limit(input.limit);
    }),

  /**
   * Approve a proposal. The act that turns a record into an authority.
   *
   * Human actors only, and this is the load-bearing line of the whole
   * mechanism. `agentCan` narrows what an agent may do, but nothing in the
   * permission table distinguishes "approve a change" from any other use of
   * `ai:use` — so the check is here, on the actor kind, where it cannot be
   * widened by giving somebody a bigger role.
   */
  approve: workspaceProcedure
    .meta({ permission: 'ai:use' })
    .input(z.object({ workspaceId: uuid.optional(), approvalId: uuid }))
    .mutation(async ({ ctx, input }) => {
      if (ctx.actor.kind !== 'human') {
        throw errors.forbidden('approve a change on your own behalf');
      }

      const [approved] = await ctx.db
        .update(aiApprovals)
        .set({ approvedAt: new Date(), approvedById: ctx.actor.userId })
        .where(
          and(
            eq(aiApprovals.id, input.approvalId),
            eq(aiApprovals.workspaceId, ctx.workspace.id),
            // Only the person the agent is acting for. See `propose`.
            eq(aiApprovals.userId, ctx.actor.userId),
            // Approving twice is not an error worth raising, but it must not
            // move `approved_at` forward on something already spent.
            isNull(aiApprovals.approvedAt),
            isNull(aiApprovals.consumedAt),
            sql`${aiApprovals.expiresAt} > now()`,
          ),
        )
        .returning({ id: aiApprovals.id, path: aiApprovals.procedurePath });

      // Same message for absent, expired, spent and somebody else's: the id is
      // a bearer capability and the difference is a probe result.
      if (!approved) {
        throw errors.notFound('pending approval');
      }

      return approved;
    }),

  /**
   * Decline a proposal.
   *
   * Recorded rather than deleted. A rejection is the most interesting row in
   * this table — it is the case where confirm-before-write actually stopped
   * something — and `ai_audit_log.approved` was designed around reading them
   * back. Expiring it immediately is what makes it unusable; the row stays.
   */
  /**
   * One model round trip, paid for with the workspace's own key.
   *
   * The tool loop lives outside the procedure layer — see `runAgentTurn` for
   * why — so this is how it reaches a provider without ever holding the
   * credential. The plaintext key exists here, inside one transaction, and is
   * gone when it returns.
   *
   * No `ai` block: a tool that let the model call a model is a loop with no
   * bound and no purpose.
   *
   * Worth knowing: a member with `ai:use` can send arbitrary prompts through
   * this, which is the same thing the assistant does and is the workspace's own
   * budget being spent. `ai_keys.monthly_budget_usd` is the cap that makes that
   * bounded rather than a promise.
   */
  complete: workspaceProcedure
    .meta({ permission: 'ai:use', rateLimit: 'ai' })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        provider: providerName,
        model: z.string().trim().min(1).max(200),
        system: z.string().max(100_000).optional(),
        messages: z.array(message).min(1),
        tools: z
          .array(
            z.object({
              name: z.string(),
              description: z.string(),
              inputSchema: z.record(z.string(), z.unknown()),
            }),
          )
          .optional(),
        maxTokens: z.number().int().min(1).max(64_000),
        temperature: z.number().min(0).max(2).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (!ctx.ai) {
        throw errors.internal(new Error('no AI gateway is configured on this server'));
      }

      const credential = await openProviderKey(ctx, input.provider as AiProvider);

      const completion = await client(ctx, input.provider, credential).complete({
        signal: AbortSignal.timeout(MODEL_CALL_TIMEOUT_MS),
        model: input.model,
        messages: input.messages,
        maxTokens: input.maxTokens,
        ...(input.system ? { system: input.system } : {}),
        ...(input.tools?.length ? { tools: input.tools } : {}),
        ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
      });

      // After the round trip, not before. See `markKeyUsed`.
      await markKeyUsed(ctx, credential.id);

      return completion;
    }),

  /**
   * Turn text into vectors, paid for with the workspace's own key.
   *
   * The sibling of `complete`, and the same reasoning: the credential is opened
   * inside one transaction and gone when this returns. No `ai` block — the
   * assistant has `search.semantic` for asking questions, and the raw vectors
   * are of no use to a model.
   */
  embed: workspaceProcedure
    .meta({ permission: 'ai:use', rateLimit: 'ai' })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        provider: providerName,
        /** Overrides the provider's default, and the key's `config.embeddingModel`. */
        model: z.string().trim().min(1).max(200).optional(),
        input: z.array(z.string().min(1)).min(1).max(100),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (!ctx.ai) {
        throw errors.internal(new Error('no AI gateway is configured on this server'));
      }

      const credential = await openProviderKey(ctx, input.provider as AiProvider);

      // The key's own config wins over the table of defaults, so a self-hoster
      // running an Ollama model that emits 1536 is not blocked by this build's
      // idea of what Ollama returns.
      const configured = credential.config?.embeddingModel;
      const model =
        input.model ??
        (typeof configured === 'string' ? configured : null) ??
        DEFAULT_EMBEDDING_MODEL[input.provider];

      if (!model) {
        throw errors.aiUnsupported(
          input.provider,
          'a default embedding model in this build',
          'Set config.embeddingModel on the provider key to a model that returns 1536 dimensions.',
        );
      }

      const result = await client(ctx, input.provider, credential).embed({
        signal: AbortSignal.timeout(MODEL_CALL_TIMEOUT_MS),
        model,
        input: input.input,
      });

      // Before anything is stored, so the failure names the model rather than
      // arriving as a dimension mismatch from inside an insert.
      assertEmbeddingWidth(result.vectors, model);
      await markKeyUsed(ctx, credential.id);

      return { model, vectors: result.vectors, usage: result.usage };
    }),

  /**
   * Rows that have no vector yet, with the text to embed them from.
   *
   * Deliberately three round trips rather than one procedure that reads,
   * embeds and writes: doing it in one would hold locks on every row in the
   * batch across a provider request. The same reason the tool loop is not a
   * procedure.
   */
  pendingEmbeddings: workspaceProcedure
    .meta({ permission: 'ai:use' })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        kind: embeddableKind,
        limit: z.number().int().min(1).max(100).default(25),
      }),
    )
    .query(({ ctx, input }) => pendingRows(ctx, input)),

  /**
   * Write vectors back against the rows they came from.
   *
   * Each row is updated by id *and* workspace, even though row-level security
   * already scopes the statement. Tenancy is never inferred from an id alone
   * (CONTEXT §9), and an indexer handed somebody else's ids should write
   * nothing rather than rely on a policy to be the only thing standing there.
   */
  storeEmbeddings: workspaceProcedure
    .meta({ permission: 'ai:use' })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        kind: embeddableKind,
        model: z.string().trim().min(1).max(200),
        entries: z
          .array(
            z.object({ id: uuid, embedding: z.array(z.number()).length(EMBEDDING_DIMENSIONS) }),
          )
          .min(1)
          .max(100),
      }),
    )
    .mutation(({ ctx, input }) => writeEmbeddings(ctx, input)),

  /**
   * The audit row for one assistant turn (§7 rule 5).
   *
   * Written here rather than by the choke point, which was the first plan and
   * was wrong: `prompt` is NOT NULL and a tool call does not have one. The row
   * belongs to a turn, and `tools_called` is an array because a turn is many
   * calls. Only the runtime knows both.
   *
   * `ai_approvals.run_id` is the join to what was authorised, so a row here and
   * the approvals beside it answer "what caused this write, and who allowed
   * it?" together.
   */
  /**
   * Index one batch of one kind, end to end, on the server.
   *
   * `pendingEmbeddings` → `embed` → `storeEmbeddings` from a browser would hand
   * the page a choice of key and a thousand vectors to carry back. Here the
   * server picks the key that can embed, and the page only ever sees counts.
   *
   * Started by a person, one batch per call. Nothing indexes in the background:
   * every vector is a provider call billed to the workspace, so spending starts
   * when somebody asks for it and stops when they close the page.
   */
  indexBatch: workspaceProcedure
    .meta({ permission: 'ai:use', rateLimit: 'ai' })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        kind: embeddableKind,
        limit: z.number().int().min(1).max(100).default(25),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const choice = await findEmbeddingModel(ctx);
      if (!choice) {
        throw errors.conflict(
          'No key in this workspace can make embeddings. Add an OpenAI, OpenRouter or Azure OpenAI key in Settings → AI, or set an embedding model on an Ollama key.',
          { reason: 'no_embedding_key' },
        );
      }

      const rows = await pendingRows(ctx, input);
      // A row with nothing to say has nothing to embed, and a provider refuses
      // an empty string. It stays unindexed rather than failing the batch.
      const usable = rows.filter((row) => row.text.length > 0);
      if (usable.length === 0) return { indexed: 0, skipped: rows.length, more: false };

      const credential = await openProviderKey(ctx, choice.provider);
      const result = await client(ctx, credential.provider, credential).embed({
        signal: AbortSignal.timeout(MODEL_CALL_TIMEOUT_MS),
        model: choice.model,
        input: usable.map((row) => row.text),
      });
      assertEmbeddingWidth(result.vectors, choice.model);
      await markKeyUsed(ctx, credential.id);

      const entries = usable.flatMap((row, index) => {
        const embedding = result.vectors[index];
        return embedding ? [{ id: row.id, embedding }] : [];
      });
      const written = await writeEmbeddings(ctx, {
        kind: input.kind,
        model: choice.model,
        entries,
      });

      return {
        indexed: written.indexed,
        skipped: rows.length - usable.length,
        // A full batch that wrote something may have company. One that wrote
        // nothing would come back identical next time, so it ends the run.
        more: rows.length === input.limit && written.indexed > 0,
      };
    }),

  /**
   * Search by meaning, from the question a person typed.
   *
   * Says why it cannot, rather than failing: the palette offers this to every
   * member, and most of them cannot see which keys the workspace has.
   */
  searchByMeaning: workspaceProcedure
    .meta({ permission: 'ai:use', rateLimit: 'ai' })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        q: z.string().trim().min(1).max(500),
        limit: z.number().int().min(1).max(50).default(20),
      }),
    )
    .mutation(
      async ({
        ctx,
        input,
      }): Promise<{
        available: boolean;
        reason: 'no_gateway' | 'no_embedding_key' | null;
        hits: SearchHit[];
      }> => {
        if (!ctx.ai) return { available: false, reason: 'no_gateway', hits: [] };

        const choice = await findEmbeddingModel(ctx);
        if (!choice) return { available: false, reason: 'no_embedding_key', hits: [] };

        const credential = await openProviderKey(ctx, choice.provider);
        const result = await client(ctx, credential.provider, credential).embed({
          signal: AbortSignal.timeout(MODEL_CALL_TIMEOUT_MS),
          model: choice.model,
          input: [input.q],
        });
        assertEmbeddingWidth(result.vectors, choice.model);
        await markKeyUsed(ctx, credential.id);

        const embedding = result.vectors[0];
        if (!embedding) throw errors.internal(new Error('the provider returned no vector'));

        const hits = await semanticHits(ctx, {
          embedding,
          limit: input.limit,
          maxDistance: 0.65,
        });
        return { available: true, reason: null, hits };
      },
    ),

  recordRun: workspaceProcedure
    .meta({ permission: 'ai:use' })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        conversationId: uuid.optional(),
        agentId: uuid.optional(),
        prompt: z.string().min(1).max(100_000),
        surface: z.enum(['web', 'mcp_stdio', 'mcp_http', 'scheduler', 'automation']),
        provider: providerName.optional(),
        model: z.string().max(200).optional(),
        toolsCalled: z
          .array(
            z.object({
              name: z.string(),
              callId: z.string().optional(),
              durationMs: z.number().optional(),
              ok: z.boolean(),
              error: z.string().optional(),
            }),
          )
          .default([]),
        result: z.record(z.string(), z.unknown()).optional(),
        status: z.enum(['success', 'failure', 'skipped', 'running']),
        error: z.string().max(2000).optional(),
        inputTokens: z.number().int().nonnegative().optional(),
        outputTokens: z.number().int().nonnegative().optional(),
        durationMs: z.number().int().nonnegative().optional(),
        /** False for a turn that ended waiting on somebody. Those are the rows worth reading. */
        approved: z.boolean().default(false),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // What it cost, when that is knowable. Priced from the key's own
      // configuration rather than from a table in here — see `lib/spend.ts`.
      // A run with no token counts, no provider, or an unpriced key leaves the
      // column null, which is what `spentThisMonth` skips: a cap enforced
      // against a guessed cost cannot be reconciled against an invoice.
      const costUsd = await costFor(ctx, input);

      const [recorded] = await ctx.db
        .insert(aiAuditLog)
        .values({
          workspaceId: ctx.workspace.id,
          // The person whose permissions everything in this turn ran under,
          // whether they typed it or a schedule did.
          userId: ctx.actor.userId,
          ...(input.agentId ? { agentId: input.agentId } : {}),
          ...(input.conversationId ? { conversationId: input.conversationId } : {}),
          prompt: input.prompt,
          surface: input.surface,
          ...(input.provider ? { provider: input.provider } : {}),
          ...(input.model ? { model: input.model } : {}),
          toolsCalled: input.toolsCalled,
          ...(input.result ? { result: input.result } : {}),
          status: input.status,
          ...(input.error ? { error: input.error } : {}),
          ...(input.inputTokens !== undefined ? { inputTokens: input.inputTokens } : {}),
          ...(input.outputTokens !== undefined ? { outputTokens: input.outputTokens } : {}),
          ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
          ...(costUsd !== null ? { costUsd } : {}),
          approved: input.approved,
        })
        .returning({ id: aiAuditLog.id });

      if (!recorded) throw errors.internal('the audit insert returned no row');
      return recorded;
    }),

  reject: workspaceProcedure
    .meta({ permission: 'ai:use' })
    .input(z.object({ workspaceId: uuid.optional(), approvalId: uuid }))
    .mutation(async ({ ctx, input }) => {
      if (ctx.actor.kind !== 'human') {
        throw errors.forbidden('decline a change on your own behalf');
      }

      const [rejected] = await ctx.db
        .update(aiApprovals)
        .set({ expiresAt: new Date() })
        .where(
          and(
            eq(aiApprovals.id, input.approvalId),
            eq(aiApprovals.workspaceId, ctx.workspace.id),
            eq(aiApprovals.userId, ctx.actor.userId),
            isNull(aiApprovals.approvedAt),
            isNull(aiApprovals.consumedAt),
          ),
        )
        .returning({ id: aiApprovals.id });

      if (!rejected) throw errors.notFound('pending approval');

      return rejected;
    }),
});

/**
 * What a recorded turn cost, or `null` when that is not knowable.
 *
 * Reads the price off the key for that provider — the row, not the credential,
 * so nothing is decrypted to answer an accounting question. Three ways to get
 * `null`, all of them honest: the caller reported no token counts, the run
 * named no provider, or the key carries no prices. `spentThisMonth` sums only
 * the rows that have a number, so a null here means this turn does not count
 * against a cap rather than that it counted as zero.
 */
async function costFor(
  ctx: WorkspaceContext,
  input: { provider?: string; inputTokens?: number; outputTokens?: number },
): Promise<string | null> {
  if (!input.provider) return null;
  if (input.inputTokens === undefined && input.outputTokens === undefined) return null;

  const [key] = await ctx.db
    .select({ config: aiKeys.config })
    .from(aiKeys)
    .where(
      and(
        eq(aiKeys.workspaceId, ctx.workspace.id),
        eq(aiKeys.provider, input.provider as AiProvider),
        isNull(aiKeys.revokedAt),
      ),
    )
    // The same ordering `openProviderKey` uses, so the key that was charged is
    // the key that prices it.
    .orderBy(desc(aiKeys.isDefault), desc(aiKeys.createdAt))
    .limit(1);

  const prices = pricesFrom(key?.config);
  if (!prices) return null;

  return costOf(
    { inputTokens: input.inputTokens ?? 0, outputTokens: input.outputTokens ?? 0 },
    prices,
  );
}

/* -------------------------------------------------------------------------- */
/*  Embedding batches                                                          */
/* -------------------------------------------------------------------------- */

type EmbeddableKind = keyof typeof EMBEDDABLE;

/** Rows of one kind that have no vector yet, with the text to embed them from. */
async function pendingRows(
  ctx: WorkspaceContext,
  input: { kind: EmbeddableKind; limit: number },
): Promise<Array<{ id: string; text: string }>> {
  const table = EMBEDDABLE[input.kind];

  const rows = await ctx.db
    .select({ id: table.id, a: table.primary, b: table.secondary })
    .from(table.table)
    .where(
      and(
        eq(table.workspaceId, ctx.workspace.id),
        isNull(table.deletedAt),
        isNull(table.embedding),
      ),
    )
    .limit(input.limit);

  return rows.map((row) => ({ id: row.id, text: embeddableText([row.a, row.b]) }));
}

/** Write vectors back against the rows they came from, in one statement. */
async function writeEmbeddings(
  ctx: WorkspaceContext,
  input: {
    kind: EmbeddableKind;
    model: string;
    entries: Array<{ id: string; embedding: number[] }>;
  },
): Promise<{ indexed: number; requested: number }> {
  const table = EMBEDDABLE[input.kind];

  // Which model produced them. Comparing vectors from two models silently
  // ranks nonsense, so a re-index after a model change has to be
  // detectable, and this is where it is detected from.
  const aiContext = JSON.stringify({
    embeddingModel: input.model,
    generatedAt: new Date().toISOString(),
  });

  /**
   * One statement for the whole batch.
   *
   * This was a `for` loop of up to a hundred single-row updates, each its
   * own round trip, all inside the procedure's transaction — so a re-index
   * held a transaction open for a hundred round trips and the indexer's
   * throughput was network latency times batch size. Against a managed
   * Postgres that is most of a second per batch, spent waiting.
   *
   * Drizzle has no multi-row update builder, hence the raw statement. The
   * column names are written out rather than derived because `embedding`
   * and `ai_context` come from the shared mixin in `schema/_shared.ts` —
   * every embeddable table has exactly these two.
   */
  const values = sql.join(
    input.entries.map(
      (entry) =>
        sql`(${entry.id}::uuid, ${JSON.stringify(entry.embedding)}::vector, ${aiContext}::jsonb)`,
    ),
    sql`, `,
  );

  const written = await ctx.db.execute<{ id: string }>(sql`
    update ${table.table} as target
       set embedding = source.embedding,
           ai_context = source.ai_context
      from (values ${values}) as source(id, embedding, ai_context)
     where target.id = source.id
       and target.workspace_id = ${ctx.workspace.id}
       and target.deleted_at is null
    returning target.id
  `);

  /**
   * What was actually written, not what was asked for.
   *
   * This returned `input.entries.length` regardless — so an indexer handed
   * ids from another workspace was told it had indexed them, in the one
   * procedure whose own docstring says such a call must write nothing. A
   * caller that retries until the count matches would have looped forever
   * on a silent success.
   */
  return { indexed: written.length, requested: input.entries.length };
}
