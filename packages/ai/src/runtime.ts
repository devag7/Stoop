import type {
  AiCompletion,
  AiCompletionRequest,
  AiContent,
  AiMessage,
  AiUsage,
} from '@sprintwire/api';

import type { AiTool } from './registry.js';

/**
 * The tool loop.
 *
 * Deliberately pure: it is handed two functions — one that asks a model, one
 * that calls a procedure — and knows nothing about HTTP, tRPC or the database.
 * That is what makes the interesting behaviour testable, because the
 * interesting behaviour is not "does it call the model", it is what it does
 * when a tool does not exist, fails, needs approval, or returns half a
 * megabyte.
 *
 * ## Why the loop is not inside a procedure
 *
 * `workspaceProcedure` runs its whole body in one transaction. A turn that
 * created a work item at step one and finished at step five would hold that
 * row's locks — and the workspace write counter's — across every model round
 * trip in between, serialising every other write in the workspace behind a
 * model's latency. So the driver in `apps/server` runs this loop and makes each
 * tool call its own short-lived caller, exactly as the WebSocket gateway
 * already does. Every database touch is still a procedure; there is no second
 * path.
 */

/** One tool call, as `ai_audit_log.tools_called` records it. */
export interface ToolCallRecord {
  name: string;
  callId?: string;
  durationMs?: number;
  ok: boolean;
  error?: string;
}

/** A change the user has to approve before it will run. See §7 rule 3. */
export interface PendingApproval {
  approvalId: string;
  path: string;
  name: string;
  args: Record<string, unknown>;
  risk: string;
}

export interface ToolOutcome {
  ok: boolean;
  /** What the model is told. The error message when `ok` is false. */
  content: string;
  /**
   * Set when the procedure refused pending a person's approval, and the
   * proposal has been recorded. Its presence ends the turn.
   */
  approval?: PendingApproval;
}

export interface ToolCall {
  /** The tRPC path. */
  path: string;
  /** The model-facing name, for the audit record. */
  name: string;
  input: Record<string, unknown>;
}

export type ToolInvoker = (call: ToolCall) => Promise<ToolOutcome>;
export type Completer = (request: AiCompletionRequest) => Promise<AiCompletion>;

export interface AgentTurnRequest {
  model: string;
  /** The person's message. */
  prompt: string;
  system?: string;
  /** Prior turns, so a conversation is one thread rather than a series of them. */
  history?: AiMessage[];
  /** Already narrowed to what this caller's role allows — see `toolsFor`. */
  tools: readonly AiTool[];
  maxTokens: number;
  temperature?: number;
  /**
   * How many model round trips one turn may take.
   *
   * A bound, not a target. Without it a model that keeps calling a failing tool
   * spends a workspace's budget in a loop that looks, from outside, like the
   * assistant thinking.
   */
  maxSteps: number;
  signal?: AbortSignal;
}

export type TurnStop = 'end' | 'max_steps' | 'max_tokens' | 'awaiting_approval';

export interface AgentTurnResult {
  /** The whole conversation, ready to be the `history` of the next turn. */
  messages: AiMessage[];
  /** The assistant's prose, concatenated across steps. */
  text: string;
  toolsCalled: ToolCallRecord[];
  usage: AiUsage;
  steps: number;
  stop: TurnStop;
  /** Non-empty exactly when `stop` is `awaiting_approval`. */
  pendingApprovals: PendingApproval[];
}

/**
 * How much of a tool's result the model is shown.
 *
 * A `list` over a busy project answers with far more than the turn can afford,
 * and a context window spent on one result is a turn that cannot finish. The
 * truncation says so in the text rather than silently ending mid-JSON, because
 * a model shown a truncated array with no marker will reason about it as if it
 * were the whole thing.
 */
const MAX_RESULT_CHARS = 8_000;

export async function runAgentTurn(
  request: AgentTurnRequest,
  complete: Completer,
  invoke: ToolInvoker,
): Promise<AgentTurnResult> {
  const byName = new Map(request.tools.map((tool) => [tool.name, tool]));
  const definitions = request.tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  }));

  const messages: AiMessage[] = [
    ...(request.history ?? []),
    { role: 'user', content: [{ type: 'text', text: request.prompt }] },
  ];

  const toolsCalled: ToolCallRecord[] = [];
  const usage: AiUsage = { inputTokens: 0, outputTokens: 0 };
  const text: string[] = [];
  const pendingApprovals: PendingApproval[] = [];

  let steps = 0;
  let stop: TurnStop = 'max_steps';

  while (steps < request.maxSteps) {
    steps += 1;

    const completion = await complete({
      model: request.model,
      // A copy. `messages` goes on being appended to for the rest of the turn,
      // and handing a live array across an interface boundary means anything
      // that keeps it — an adapter, a test double — is looking at a different
      // conversation by the time it reads it.
      messages: [...messages],
      maxTokens: request.maxTokens,
      ...(request.system ? { system: request.system } : {}),
      ...(definitions.length > 0 ? { tools: definitions } : {}),
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(request.signal ? { signal: request.signal } : {}),
    });

    usage.inputTokens += completion.usage.inputTokens;
    usage.outputTokens += completion.usage.outputTokens;

    for (const block of completion.content) {
      if (block.type === 'text' && block.text) text.push(block.text);
    }

    messages.push({ role: 'assistant', content: completion.content });

    const calls = completion.content.filter(
      (block): block is Extract<AiContent, { type: 'tool_use' }> => block.type === 'tool_use',
    );

    if (completion.stopReason !== 'tool_use' || calls.length === 0) {
      stop = completion.stopReason === 'max_tokens' ? 'max_tokens' : 'end';
      break;
    }

    const results: AiContent[] = [];
    const seenIds = new Set<string>();
    let awaiting = false;

    for (const call of calls) {
      // Two calls sharing an id in one turn cannot be told apart on the way
      // back. Google synthesises ids from the function name, so this is exactly
      // what two parallel calls to one tool produce there — and the second
      // result would silently answer the first call. Refused with an
      // instruction the model can act on rather than dropped.
      if (seenIds.has(call.id)) {
        results.push({
          type: 'tool_result',
          toolUseId: call.id,
          content: `Two calls to ${call.name} arrived with the same id. Make them one at a time.`,
          isError: true,
        });
        toolsCalled.push({
          name: call.name,
          callId: call.id,
          ok: false,
          error: 'duplicate call id',
        });
        continue;
      }
      seenIds.add(call.id);

      const tool = byName.get(call.name);
      if (!tool) {
        // Fed back rather than thrown. A model that invented a tool name can
        // correct itself; ending the turn teaches it nothing and loses the work
        // of every step before this one.
        results.push({
          type: 'tool_result',
          toolUseId: call.id,
          content: `There is no tool called ${call.name}.`,
          isError: true,
        });
        toolsCalled.push({ name: call.name, callId: call.id, ok: false, error: 'unknown tool' });
        continue;
      }

      const startedAt = Date.now();
      const outcome = await invoke({ path: tool.path, name: tool.name, input: call.input });
      const durationMs = Date.now() - startedAt;

      toolsCalled.push({
        name: call.name,
        callId: call.id,
        durationMs,
        ok: outcome.ok,
        ...(outcome.ok ? {} : { error: outcome.content.slice(0, 500) }),
      });

      if (outcome.approval) {
        pendingApprovals.push(outcome.approval);
        awaiting = true;
      }

      results.push({
        type: 'tool_result',
        toolUseId: call.id,
        content: truncate(outcome.content),
        ...(outcome.ok ? {} : { isError: true }),
      });
    }

    messages.push({ role: 'user', content: results });

    // The turn ends here, and this is the case a naive loop gets wrong. A
    // refusal pending approval looks like any other tool error, so feeding it
    // back invites the model to try the same call again — and again, until
    // `maxSteps`, spending the budget on a change nobody has looked at yet. The
    // person has to answer before there is anything to continue.
    if (awaiting) {
      stop = 'awaiting_approval';
      break;
    }
  }

  return {
    messages,
    text: text.join('\n'),
    toolsCalled,
    usage,
    steps,
    stop,
    pendingApprovals,
  };
}

function truncate(content: string): string {
  if (content.length <= MAX_RESULT_CHARS) return content;
  return `${content.slice(0, MAX_RESULT_CHARS)}\n\n[truncated: ${content.length - MAX_RESULT_CHARS} more characters. Narrow the query rather than assuming this is everything.]`;
}
