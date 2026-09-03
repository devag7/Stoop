import { describe, expect, it } from 'vitest';

import { type Instance, type McpToolSpec, ProcedureError } from './client.js';
import { callTool, descriptionFor, schemaFor } from './tools.js';

/**
 * What Claude is told when the instance says no.
 *
 * Over MCP there is no panel to render a diff into — the person is in a chat
 * window, possibly on a different machine from the browser. So a refusal has to
 * be an instruction, and the cases below are the ones where a bad message costs
 * a turn or, worse, produces a confident wrong answer.
 */

const TOOL: McpToolSpec = {
  name: 'workItem_delete',
  path: 'workItem.delete',
  description: 'Delete a work item.',
  inputSchema: {
    type: 'object',
    properties: { workspaceId: { type: 'string' }, id: { type: 'string' } },
    required: ['id', 'workspaceId'],
  },
  mutation: true,
  risk: 'destructive',
  autoApproved: false,
};

const READ: McpToolSpec = {
  ...TOOL,
  name: 'workItem_list',
  path: 'workItem.list',
  mutation: false,
};

function instanceThat(behaviour: {
  onQuery?: (path: string, input: unknown) => unknown;
  onMutate?: (path: string, input: unknown) => unknown;
}): Instance & { calls: Array<{ path: string; input: unknown }> } {
  const calls: Array<{ path: string; input: unknown }> = [];
  return {
    calls,
    baseUrl: 'https://sprintwire.example.com',
    workspaceId: 'ws-1',
    async query(path, input) {
      calls.push({ path, input });
      return behaviour.onQuery?.(path, input) as never;
    },
    async mutate(path, input) {
      calls.push({ path, input });
      return behaviour.onMutate?.(path, input) as never;
    },
    async tools() {
      throw new Error('not used here');
    },
  };
}

describe('calling a tool', () => {
  it('scopes every call to the connection’s workspace', async () => {
    // Not something the model chooses. A model that could choose it would be one
    // argument away from asking about a workspace it was not connected to — the
    // procedure layer refuses that, but not offering it is better than refusing
    // it, because a refusal costs a turn.
    const instance = instanceThat({ onQuery: () => [] });
    await callTool(instance, READ, { id: 'abc' });

    expect(instance.calls[0]?.input).toMatchObject({ workspaceId: 'ws-1', id: 'abc' });
  });

  it('overrides a workspace the model supplied anyway', async () => {
    const instance = instanceThat({ onQuery: () => [] });
    await callTool(instance, READ, { workspaceId: 'somebody-elses' });

    expect(instance.calls[0]?.input).toMatchObject({ workspaceId: 'ws-1' });
  });

  it('turns a refusal into a proposal and says where to approve it', async () => {
    // The whole of confirm-before-write over MCP. Reporting "forbidden" here
    // would be true and useless: nothing is wrong, somebody just has to say yes.
    const instance = instanceThat({
      onMutate: (path) => {
        if (path === 'ai.propose') return { approvalId: 'ap_42' };
        throw new ProcedureError({
          code: 'AI_CONFIRMATION_REQUIRED',
          message: 'This change needs approval before it runs.',
          reason: 'no_approval',
        });
      },
    });

    const result = await callTool(instance, TOOL, { id: 'abc' });

    expect(result.isError).toBe(true);
    expect(result.content).toContain('ap_42');
    expect(result.content).toContain('https://sprintwire.example.com');
    expect(result.content).toContain('Nothing has changed yet');
    // And it says that changing the arguments invalidates it, because that is
    // the property the approval has and a model will otherwise retry loosely.
    expect(result.content).toContain('Changing any argument invalidates the approval');

    // The proposal carries the same arguments the call had, or the fingerprint
    // would bind an approval to something other than what runs.
    const proposal = instance.calls.find((call) => call.path === 'ai.propose');
    expect(proposal?.input).toMatchObject({
      path: 'workItem.delete',
      risk: 'destructive',
      args: { workspaceId: 'ws-1', id: 'abc' },
    });
  });

  it('flattens field errors so a model can act on them', async () => {
    // §7 rule 1. A model shown `{"title":["Required"]}` inside a stack trace
    // retries the same call; one shown the field and the problem fixes it.
    const instance = instanceThat({
      onMutate: () => {
        throw new ProcedureError({
          code: 'VALIDATION_FAILED',
          message: 'Some values were not valid.',
          fieldErrors: { title: ['Required'], projectId: ['Expected a uuid'] },
        });
      },
    });

    const result = await callTool(instance, TOOL, {});

    expect(result.content).toContain('title: Required');
    expect(result.content).toContain('projectId: Expected a uuid');
  });

  it('passes a permission refusal through as written', async () => {
    // These messages were written to be read by whoever hit them, and the agent
    // variant already says "the assistant is not allowed to do this, even on
    // your behalf". Rewording it here would lose that.
    const instance = instanceThat({
      onMutate: () => {
        throw new ProcedureError({
          code: 'FORBIDDEN',
          message:
            'You do not have permission to workspace manage members — the assistant is not allowed to do this, even on your behalf.',
        });
      },
    });

    const result = await callTool(instance, TOOL, { id: 'abc' });
    expect(result.content).toContain('even on your behalf');
  });

  it('names the instance when it cannot be reached at all', async () => {
    const instance = instanceThat({
      onQuery: () => {
        throw new Error('fetch failed');
      },
    });

    const result = await callTool(instance, READ, {});
    expect(result.content).toContain('https://sprintwire.example.com');
  });
});

describe('what the model is shown about a tool', () => {
  it('hides the workspace argument the connection already decided', async () => {
    // Leaving it in invites the model to supply one, and every value it could
    // invent is wrong.
    const schema = schemaFor(TOOL);
    expect(Object.keys(schema.properties as object)).toEqual(['id']);
    expect(schema.required).toEqual(['id']);
  });

  it('leaves a schema without one untouched', async () => {
    const schema = schemaFor({ ...TOOL, inputSchema: { type: 'object', properties: {} } });
    expect(schema).toEqual({ type: 'object', properties: {} });
  });

  it('warns that a change will wait for a person', async () => {
    // So the model can say so before making the call, rather than reporting a
    // failure afterwards.
    expect(descriptionFor(TOOL)).toContain('wait for the person to approve');
  });

  it('says nothing extra about a read', async () => {
    expect(descriptionFor(READ)).toBe('Delete a work item.');
  });

  it('says nothing extra about a change that was pre-approved', async () => {
    expect(descriptionFor({ ...TOOL, autoApproved: true, risk: 'low' })).toBe(
      'Delete a work item.',
    );
  });
});
