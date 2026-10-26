import {
  type AgentTurnResult,
  type AiTool,
  type ToolOutcome,
  buildToolRegistry,
  runAgentTurn,
  toolsFor,
} from '@sprintwire/ai';
import type { AppRouter, Context, SecretSealer } from '@sprintwire/api';
import { type AiGateway, type AiMessage, createCallerFactory } from '@sprintwire/api';
import type { Database } from '@sprintwire/db';
import type { RealtimeBus } from '@sprintwire/realtime';
import type { Role } from '@sprintwire/shared';
import { z } from 'zod';

/**
 * What drives one assistant turn.
 *
 * The loop itself is in `@sprintwire/ai` and knows nothing about tRPC. This is
 * the part that does: it builds a context per call, so every tool runs in its
 * own short transaction through the choke point, and the turn as a whole holds
 * none. See the note in `runtime.ts` for why that is not negotiable.
 *
 * Two actor kinds are used deliberately. Tool calls run as `agent`, which is
 * what makes `agentCan` and confirm-before-write apply to them. The model call
 * and the audit write run as `human`, because they are the person's own request
 * and their own budget — an agent has no business deciding to spend either.
 */

const SYSTEM_PROMPT = `You are the assistant inside SprintWire, a team chat platform: channels, threads, direct messages and collaborative documents, all in one workspace.

Answer only from what the tools return. If the tools do not have something, say you do not have it in this workspace — do not guess a value, an id, a name or a date. Every factual claim must come from a tool result.

Prefer search.query to find messages, channels and documents by their words; message.list reads a conversation in order. Use search.semantic when the person describes something in their own words rather than quoting it.

Changes need the person's approval before they happen. Propose one change at a time and explain what it will do.`;

export interface AgentDriverOptions {
  db: Database;
  router: AppRouter;
  secrets: SecretSealer;
  ai: AiGateway;
  bus?: RealtimeBus;
}

export interface TurnRequest {
  workspaceId: string;
  userId: string;
  email: string;
  role: Role;
  prompt: string;
  provider: string;
  model: string;
  history?: AiMessage[];
  conversationId?: string;
  surface: 'web' | 'mcp_stdio' | 'mcp_http' | 'scheduler' | 'automation';
  maxSteps?: number;
  maxTokens?: number;
  /**
   * Narrow the tools further, to these procedure paths.
   *
   * A scheduled agent's `tool_allowlist`. Intersected with what the run-as
   * user's role already allows, never unioned — so widening this list can only
   * ever take tools away, and an allowlist naming `workspace.remove` grants
   * nothing. Absent means "everything the role allows".
   */
  allowTools?: readonly string[];
}

export interface AgentDriver {
  run(request: TurnRequest): Promise<AgentTurnResult>;
  /** The tools this role would be offered. Exposed so MCP can list them. */
  toolsFor(role: Role): AiTool[];
}

export function createAgentDriver(options: AgentDriverOptions): AgentDriver {
  const createCaller = createCallerFactory(options.router);
  // Built once. It is a read of the router, and the router does not change
  // while the process is running.
  const registry = buildToolRegistry(options.router);

  const contextFor = (request: TurnRequest, kind: 'human' | 'agent', runId: string): Context => ({
    db: options.db,
    session: { userId: request.userId, email: request.email },
    actor: {
      kind,
      userId: request.userId,
      ...(kind === 'agent'
        ? { origin: request.surface === 'web' ? ('assistant' as const) : ('mcp' as const), runId }
        : {}),
    },
    request: {},
    secrets: options.secrets,
    ai: options.ai,
    ...(options.bus ? { bus: options.bus } : {}),
    observed: {},
  });

  return {
    toolsFor: (role) => toolsFor(registry, role),

    async run(request) {
      const runId = crypto.randomUUID();
      const startedAt = Date.now();

      // Intersected, not unioned. The allowlist is a second gate on top of the
      // role, so a scheduled agent can be given less than its owner has and
      // never more — and a path in the list that the role does not permit
      // simply is not there.
      const permitted = toolsFor(registry, request.role);
      const allowed = request.allowTools?.length ? new Set(request.allowTools) : null;
      const tools = allowed
        ? permitted.filter((tool) => allowed.has(tool.path) || allowed.has(tool.name))
        : permitted;

      const asHuman = createCaller(contextFor(request, 'human', runId));

      const result = await runAgentTurn(
        {
          model: request.model,
          prompt: request.prompt,
          system: SYSTEM_PROMPT,
          tools,
          maxTokens: request.maxTokens ?? 4096,
          maxSteps: request.maxSteps ?? 8,
          ...(request.history ? { history: request.history } : {}),
        },

        // One model round trip, inside its own transaction, so the credential
        // never leaves the procedure layer.
        (completion) =>
          asHuman.ai.complete({
            workspaceId: request.workspaceId,
            provider: request.provider as never,
            model: completion.model,
            messages: completion.messages,
            maxTokens: completion.maxTokens,
            ...(completion.system ? { system: completion.system } : {}),
            ...(completion.tools ? { tools: completion.tools } : {}),
          }),

        // One tool call, as an agent, in its own transaction.
        async (call): Promise<ToolOutcome> => {
          const asAgent = createCaller(contextFor(request, 'agent', runId));
          const input = { workspaceId: request.workspaceId, ...call.input };

          try {
            const value: unknown = await invoke(asAgent, call.path, input);
            return { ok: true, content: JSON.stringify(value ?? null) };
          } catch (error) {
            const failure = describe(error);

            // A refusal pending approval is not a failure to report back — it
            // is a question for the person. Recording the proposal here is what
            // turns "this needs approval" into something they can act on, and
            // the fingerprint binds it to these exact arguments.
            if (failure.code === 'AI_CONFIRMATION_REQUIRED' && failure.reason === 'no_approval') {
              const tool = tools.find((candidate) => candidate.path === call.path);
              const proposal = await asAgent.ai.propose({
                workspaceId: request.workspaceId,
                path: call.path,
                args: input,
                risk: tool?.risk ?? 'medium',
              });

              return {
                ok: false,
                content: `This change is waiting for ${request.email} to approve it.`,
                approval: {
                  approvalId: proposal.approvalId,
                  path: call.path,
                  name: call.name,
                  args: input,
                  risk: proposal.risk,
                },
              };
            }

            return { ok: false, content: failure.message };
          }
        },
      );

      // §7 rule 5. Written whatever happened, including the turn that ended
      // waiting on somebody — those are the rows worth reading.
      await asHuman.ai.recordRun({
        workspaceId: request.workspaceId,
        prompt: request.prompt,
        surface: request.surface,
        provider: request.provider as never,
        model: request.model,
        toolsCalled: result.toolsCalled,
        result: { text: result.text, stop: result.stop },
        status: result.stop === 'end' ? 'success' : 'skipped',
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        durationMs: Date.now() - startedAt,
        approved: result.stop !== 'awaiting_approval',
        ...(request.conversationId ? { conversationId: request.conversationId } : {}),
      });

      return result;
    },
  };
}

/**
 * Call a procedure by its dotted path.
 *
 * The registry's `path` is what the model chose, indirectly, so this walk is
 * over untrusted input — but only in the sense that a wrong path finds nothing
 * and throws. It cannot reach anything the router does not expose, and whatever
 * it does reach still runs every middleware.
 */
async function invoke(caller: unknown, path: string, input: unknown): Promise<unknown> {
  let node: unknown = caller;
  for (const segment of path.split('.')) {
    if (!node || typeof node !== 'object') throw new Error(`no procedure at ${path}`);
    node = (node as Record<string, unknown>)[segment];
  }
  if (typeof node !== 'function') throw new Error(`no procedure at ${path}`);
  return (node as (value: unknown) => Promise<unknown>)(input);
}

/** A tRPC failure as the loop needs it: a message, and whether it is a question. */
function describe(error: unknown): { message: string; code?: string; reason?: string } {
  const cause = (error as { cause?: unknown })?.cause;
  const data = (cause ?? error) as { code?: string; details?: { reason?: string } };
  const message = error instanceof Error ? error.message : String(error);

  return {
    message,
    ...(data?.code ? { code: data.code } : {}),
    ...(data?.details?.reason ? { reason: data.details.reason } : {}),
  };
}

/* -------------------------------------------------------------------------- */

/**
 * What a turn request must contain.
 *
 * Validated here rather than trusted, because this route is outside tRPC and
 * therefore outside the Zod parse every procedure gets for free. Everything it
 * lets through is still checked again by the procedures the turn calls.
 */
const historyMessage = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.array(
    z.discriminatedUnion('type', [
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
    ]),
  ),
});

export const turnRequestSchema = z.object({
  workspaceId: z.string().uuid(),
  prompt: z.string().trim().min(1).max(10_000),
  provider: z.enum(['anthropic', 'openai', 'google', 'openrouter', 'ollama', 'azure_openai']),
  model: z.string().trim().min(1).max(200),
  conversationId: z.string().uuid().optional(),
  history: z.array(historyMessage).max(100).optional(),
});
