import { type Instance, type McpToolSpec, ProcedureError } from './client.js';

/**
 * Dispatching one tool call.
 *
 * The interesting case is not success. It is what a model is told when the
 * instance says no, because over MCP there is no panel to render a diff into —
 * the person is in a chat window, possibly on a different machine from the
 * browser. So a refusal has to be an instruction they can act on.
 */

export interface ToolResult {
  content: string;
  isError: boolean;
}

/**
 * Ask for approval, and say where to give it.
 *
 * `ai.propose` records what the agent intends to do, bound by fingerprint to
 * these exact arguments. The link is the only part of confirm-before-write that
 * MCP has to add: the mechanism is the same one the web assistant uses, and the
 * approval it produces is spendable exactly once, for exactly this call.
 */
async function proposeAndExplain(
  instance: Instance,
  tool: McpToolSpec,
  input: Record<string, unknown>,
): Promise<ToolResult> {
  const proposal = await instance.mutate<{ approvalId: string }>('ai.propose', {
    workspaceId: instance.workspaceId,
    path: tool.path,
    args: input,
    risk: tool.risk,
  });

  return {
    isError: true,
    content: [
      'This change needs approval before it runs. Nothing has changed yet.',
      '',
      `  tool:     ${tool.name}`,
      `  risk:     ${tool.risk}`,
      `  approval: ${proposal.approvalId}`,
      '',
      `Ask the person to open ${instance.baseUrl} and approve it, then call this tool again with exactly the same arguments. Changing any argument invalidates the approval, which is the point of it.`,
    ].join('\n'),
  };
}

export async function callTool(
  instance: Instance,
  tool: McpToolSpec,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  // The workspace is a property of the connection, not something the model
  // should be choosing per call — and a model that could choose it would be one
  // argument away from asking about a workspace it was not connected to. The
  // procedure layer would refuse that; not offering it is better than refusing
  // it, because a refusal is a turn the model has to spend.
  const input = { ...args, workspaceId: instance.workspaceId };

  try {
    const value = tool.mutation
      ? await instance.mutate(tool.path, input)
      : await instance.query(tool.path, input);

    return { isError: false, content: JSON.stringify(value ?? null, null, 2) };
  } catch (error) {
    if (!(error instanceof ProcedureError)) {
      return {
        isError: true,
        content: `Could not reach ${instance.baseUrl}: ${error instanceof Error ? error.message : String(error)}`,
      };
    }

    const { failure } = error;

    if (failure.code === 'AI_CONFIRMATION_REQUIRED' && failure.reason === 'no_approval') {
      return proposeAndExplain(instance, tool, input);
    }

    // Field errors are what let a model fix its own arguments (§7 rule 1).
    // Flattened into the message because MCP has one text channel and a model
    // reading `{"title":["Required"]}` buried in a stack trace will retry the
    // same call.
    if (failure.fieldErrors) {
      const detail = Object.entries(failure.fieldErrors)
        .map(([field, problems]) => `  ${field}: ${problems.join(', ')}`)
        .join('\n');
      return { isError: true, content: `Some values were not valid.\n${detail}` };
    }

    // Everything else — FORBIDDEN, NOT_FOUND, CONFLICT — already carries a
    // message written to be read by whoever hit it. Passed through unchanged.
    return { isError: true, content: failure.message };
  }
}

/**
 * The JSON Schema a model sees.
 *
 * `workspaceId` is removed, because the connection already decided it. Leaving
 * it in invites the model to supply one, and the only ones it could invent are
 * wrong.
 */
export function schemaFor(tool: McpToolSpec): Record<string, unknown> {
  const schema = { ...tool.inputSchema };
  const properties = schema.properties as Record<string, unknown> | undefined;

  if (properties && 'workspaceId' in properties) {
    const { workspaceId: _connectionScope, ...rest } = properties;
    schema.properties = rest;
  }

  if (Array.isArray(schema.required)) {
    schema.required = schema.required.filter((name) => name !== 'workspaceId');
  }

  return schema;
}

/**
 * What the model is told about a tool.
 *
 * The risk note is appended rather than left to the metadata, because MCP has
 * nowhere else to put it — and a model that knows a call will stop and wait can
 * say so before making it, instead of reporting a failure afterwards.
 */
export function descriptionFor(tool: McpToolSpec): string {
  if (!tool.mutation || tool.autoApproved) return tool.description;
  return `${tool.description}\n\nThis changes data and will wait for the person to approve it before it runs.`;
}
