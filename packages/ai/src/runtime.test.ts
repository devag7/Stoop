import type { AiCompletion, AiCompletionRequest } from '@sprintwire/api';
import { describe, expect, it } from 'vitest';

import type { AiTool } from './registry.js';
import { type ToolOutcome, runAgentTurn } from './runtime.js';

/**
 * The tool loop.
 *
 * Every test here is about what the loop does when something goes wrong,
 * because the happy path is four lines and the failure paths are where a turn
 * quietly stops being useful: a model that invents a tool name, one that keeps
 * retrying a change nobody has approved, a tool that answers with half a
 * megabyte. None of those throws, and all of them look from outside like the
 * assistant thinking.
 */

const TOOLS: AiTool[] = [
  {
    name: 'workItem_list',
    path: 'workItem.list',
    description: 'List work items.',
    inputSchema: { type: 'object' },
    mutation: false,
    risk: 'low',
    permission: 'work_item:read',
    autoApproved: false,
  },
  {
    name: 'workItem_delete',
    path: 'workItem.delete',
    description: 'Delete a work item.',
    inputSchema: { type: 'object' },
    mutation: true,
    risk: 'destructive',
    permission: 'work_item:delete',
    autoApproved: false,
  },
];

function text(body: string, usage = { inputTokens: 1, outputTokens: 1 }): AiCompletion {
  return { content: [{ type: 'text', text: body }], stopReason: 'end', usage, model: 'm' };
}

function callsTool(
  calls: Array<{ id: string; name: string; input?: Record<string, unknown> }>,
  usage = { inputTokens: 1, outputTokens: 1 },
): AiCompletion {
  return {
    content: calls.map((call) => ({
      type: 'tool_use' as const,
      id: call.id,
      name: call.name,
      input: call.input ?? {},
    })),
    stopReason: 'tool_use',
    usage,
    model: 'm',
  };
}

/** A model that returns the queued completions in order, recording what it saw. */
function scriptedModel(script: AiCompletion[]) {
  const seen: AiCompletionRequest[] = [];
  let step = 0;
  const complete = async (request: AiCompletionRequest) => {
    // Snapshotted. The loop appends to its own message list as the turn goes
    // on, so recording the request by reference would make every assertion
    // here read the *end* of the turn rather than the step it was written for.
    seen.push(structuredClone(request));
    const next = script[step++];
    if (!next) throw new Error('the loop asked for more steps than the script has');
    return next;
  };
  return { complete, seen, steps: () => step };
}

function invoker(outcome: (path: string) => ToolOutcome) {
  const called: string[] = [];
  return {
    called,
    invoke: async (call: { path: string }) => {
      called.push(call.path);
      return outcome(call.path);
    },
  };
}

const ok = (): ToolOutcome => ({ ok: true, content: '[]' });

const base = { model: 'm', prompt: 'plan the sprint', tools: TOOLS, maxTokens: 1024, maxSteps: 6 };

describe('a turn that finishes', () => {
  it('returns the assistant’s words and stops', async () => {
    const model = scriptedModel([text('Here is the plan.')]);
    const result = await runAgentTurn(base, model.complete, invoker(ok).invoke);

    expect(result.text).toBe('Here is the plan.');
    expect(result.stop).toBe('end');
    expect(result.steps).toBe(1);
  });

  it('offers the model exactly the tools it was given', async () => {
    // Narrowed by role before it reaches here — see `toolsFor`. The loop must
    // not widen that, and must not send an empty `tools` array either, which
    // some providers treat as a schema error rather than as "no tools".
    const model = scriptedModel([text('ok')]);
    await runAgentTurn(base, model.complete, invoker(ok).invoke);

    expect(model.seen[0]?.tools?.map((t) => t.name)).toEqual(['workItem_list', 'workItem_delete']);

    const noTools = scriptedModel([text('ok')]);
    await runAgentTurn({ ...base, tools: [] }, noTools.complete, invoker(ok).invoke);
    expect(noTools.seen[0]?.tools).toBeUndefined();
  });

  it('feeds a tool result back and keeps going', async () => {
    const model = scriptedModel([
      callsTool([{ id: 'c1', name: 'workItem_list' }]),
      text('Three items.'),
    ]);
    const tools = invoker(ok);

    const result = await runAgentTurn(base, model.complete, tools.invoke);

    expect(tools.called).toEqual(['workItem.list']);
    expect(result.text).toBe('Three items.');
    expect(result.steps).toBe(2);
    // The result went back as a user turn, which is where this API puts it.
    expect(model.seen[1]?.messages.at(-1)?.content[0]).toMatchObject({
      type: 'tool_result',
      toolUseId: 'c1',
    });
  });

  it('adds up what the whole turn cost', async () => {
    // One row in `ai_audit_log` per turn, so a per-step number would under-report
    // every multi-step run — which is every interesting one.
    const model = scriptedModel([
      callsTool([{ id: 'c1', name: 'workItem_list' }], { inputTokens: 10, outputTokens: 5 }),
      text('done', { inputTokens: 20, outputTokens: 7 }),
    ]);
    const result = await runAgentTurn(base, model.complete, invoker(ok).invoke);

    expect(result.usage).toEqual({ inputTokens: 30, outputTokens: 12 });
  });

  it('records every call for the audit log, failures included', async () => {
    const model = scriptedModel([callsTool([{ id: 'c1', name: 'workItem_list' }]), text('done')]);
    const result = await runAgentTurn(base, model.complete, invoker(ok).invoke);

    expect(result.toolsCalled).toHaveLength(1);
    expect(result.toolsCalled[0]).toMatchObject({ name: 'workItem_list', callId: 'c1', ok: true });
    expect(result.toolsCalled[0]?.durationMs).toBeGreaterThanOrEqual(0);
  });
});

describe('a turn that goes wrong', () => {
  it('tells the model a tool does not exist instead of ending the turn', async () => {
    // A model that invented a name can correct itself. Throwing would discard
    // every step before this one and teach it nothing.
    const model = scriptedModel([
      callsTool([{ id: 'c1', name: 'workItem_teleport' }]),
      text('Sorry, let me try again.'),
    ]);
    const tools = invoker(ok);

    const result = await runAgentTurn(base, model.complete, tools.invoke);

    expect(tools.called).toEqual([]);
    expect(result.stop).toBe('end');
    expect(model.seen[1]?.messages.at(-1)?.content[0]).toMatchObject({
      isError: true,
      content: 'There is no tool called workItem_teleport.',
    });
  });

  it('hands a tool failure back as retry feedback', async () => {
    // §7 rule 1: the Zod field errors are what let the model fix its arguments.
    // Swallowing them turns a correctable mistake into a failed turn.
    const model = scriptedModel([
      callsTool([{ id: 'c1', name: 'workItem_list' }]),
      text('Retrying.'),
    ]);
    const failing = invoker(() => ({ ok: false, content: 'projectId: expected a uuid' }));

    const result = await runAgentTurn(base, model.complete, failing.invoke);

    expect(result.toolsCalled[0]).toMatchObject({ ok: false, error: 'projectId: expected a uuid' });
    expect(model.seen[1]?.messages.at(-1)?.content[0]).toMatchObject({
      isError: true,
      content: 'projectId: expected a uuid',
    });
  });

  it('refuses a second call sharing an id rather than mismatching the results', async () => {
    // Google synthesises tool-call ids from the function name, so two parallel
    // calls to one tool arrive identical. Answering both would attach the
    // second result to the first call, and nothing about that looks wrong.
    const model = scriptedModel([
      callsTool([
        { id: 'google:workItem_list', name: 'workItem_list', input: { a: 1 } },
        { id: 'google:workItem_list', name: 'workItem_list', input: { a: 2 } },
      ]),
      text('One at a time, then.'),
    ]);
    const tools = invoker(ok);

    const result = await runAgentTurn(base, model.complete, tools.invoke);

    expect(tools.called).toEqual(['workItem.list']);
    expect(result.toolsCalled[1]).toMatchObject({ ok: false, error: 'duplicate call id' });
  });

  it('stops rather than looping when the model keeps asking', async () => {
    // The bound that stops a model retrying a failing tool from spending a
    // workspace's budget in something that looks like thinking.
    const script = Array.from({ length: 10 }, () =>
      callsTool([{ id: 'c1', name: 'workItem_list' }]),
    );
    const model = scriptedModel(script);

    const result = await runAgentTurn({ ...base, maxSteps: 3 }, model.complete, invoker(ok).invoke);

    expect(result.steps).toBe(3);
    expect(result.stop).toBe('max_steps');
  });

  it('reports a truncated answer as truncated', async () => {
    const model = scriptedModel([callsTool([{ id: 'c1', name: 'workItem_list' }]), text('done')]);
    const huge = invoker(() => ({ ok: true, content: 'x'.repeat(20_000) }));

    await runAgentTurn(base, model.complete, huge.invoke);

    const result = model.seen[1]?.messages.at(-1)?.content[0] as { content: string };
    expect(result.content.length).toBeLessThan(9_000);
    // Marked, because a model shown a silently cut array reasons about it as if
    // it were the whole thing.
    expect(result.content).toContain('truncated');
  });

  it('carries max_tokens through instead of calling it a clean finish', async () => {
    const model = scriptedModel([
      {
        content: [{ type: 'text', text: 'half a th' }],
        stopReason: 'max_tokens',
        usage: { inputTokens: 1, outputTokens: 1 },
        model: 'm',
      },
    ]);
    const result = await runAgentTurn(base, model.complete, invoker(ok).invoke);
    expect(result.stop).toBe('max_tokens');
  });
});

describe('a change that needs a person', () => {
  it('ends the turn instead of asking again', async () => {
    // The one a naive loop gets wrong. A refusal pending approval looks like
    // any other tool error, so feeding it back invites the model to make the
    // same call again — and again, to maxSteps — spending the budget on a
    // change nobody has looked at. There is nothing to continue until the
    // person answers.
    const script = Array.from({ length: 10 }, () =>
      callsTool([{ id: 'c1', name: 'workItem_delete' }]),
    );
    const model = scriptedModel(script);
    const needsApproval = invoker(() => ({
      ok: false,
      content: 'This change needs approval before it runs.',
      approval: {
        approvalId: 'ap_1',
        path: 'workItem.delete',
        name: 'workItem_delete',
        args: { id: 'abc' },
        risk: 'destructive',
      },
    }));

    const result = await runAgentTurn(base, model.complete, needsApproval.invoke);

    expect(result.stop).toBe('awaiting_approval');
    expect(result.steps).toBe(1);
    expect(model.steps()).toBe(1);
    expect(result.pendingApprovals).toEqual([
      {
        approvalId: 'ap_1',
        path: 'workItem.delete',
        name: 'workItem_delete',
        args: { id: 'abc' },
        risk: 'destructive',
      },
    ]);
  });

  it('still records the refused call, and still runs the ones beside it', async () => {
    // The reads in the same turn are what the confirmation dialog is explained
    // by. Discarding them would make the user approve a change with less
    // context than the model had.
    const model = scriptedModel([
      callsTool([
        { id: 'c1', name: 'workItem_list' },
        { id: 'c2', name: 'workItem_delete' },
      ]),
    ]);
    const tools = invoker((path) =>
      path === 'workItem.delete'
        ? {
            ok: false,
            content: 'needs approval',
            approval: {
              approvalId: 'ap_1',
              path,
              name: 'workItem_delete',
              args: {},
              risk: 'destructive',
            },
          }
        : ok(),
    );

    const result = await runAgentTurn(base, model.complete, tools.invoke);

    expect(tools.called).toEqual(['workItem.list', 'workItem.delete']);
    expect(result.toolsCalled.map((c) => c.ok)).toEqual([true, false]);
    expect(result.stop).toBe('awaiting_approval');
  });

  it('leaves the conversation ready to resume once approved', async () => {
    // `messages` is the next turn's `history`. Losing the tool results here
    // would make the resumed turn start over from the prompt.
    const model = scriptedModel([callsTool([{ id: 'c1', name: 'workItem_delete' }])]);
    const result = await runAgentTurn(base, model.complete, () =>
      Promise.resolve({
        ok: false,
        content: 'needs approval',
        approval: {
          approvalId: 'ap_1',
          path: 'workItem.delete',
          name: 'workItem_delete',
          args: {},
          risk: 'destructive',
        },
      }),
    );

    expect(result.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(result.messages.at(-1)?.content[0]).toMatchObject({ type: 'tool_result' });
  });
});
