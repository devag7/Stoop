import type { Permission } from '@sprintwire/shared';

/**
 * Procedure metadata.
 *
 * The `ai` block is what turns a tRPC procedure into an AI tool. The tool
 * registry in @sprintwire/ai walks the router, reads this metadata, and derives
 * the JSON Schema from the procedure's Zod input.
 *
 * Nothing about a tool is written twice. That is the point: the AI cannot drift
 * out of sync with the API, because there is only one definition of either.
 * See docs/PROJECT.md §7.
 */
export interface AiToolMeta {
  /**
   * Expose this procedure to the AI assistant, scheduled agents, and Claude
   * over MCP. Default is false — a procedure is invisible to the AI until
   * someone deliberately opts it in.
   */
  expose: boolean;

  /**
   * What this tool does, written for a model deciding whether to call it.
   * Say what it operates on and when to prefer it over a neighbour
   * ("Update fields on a work item. Prefer over delete-then-create.").
   * Vague descriptions are the single largest cause of wrong tool selection.
   */
  description: string;

  /**
   * True when the procedure writes. Forces confirm-before-write: the agent
   * receives a diff, the caller approves, and only then does the call execute.
   */
  mutation: boolean;

  /**
   * How much damage a wrong call does.
   *
   * `low`         — reversible, scoped to one entity.
   * `medium`      — affects many entities, or is awkward to undo.
   * `destructive` — deletes data or is irreversible. Always previewed, never
   *                 available to scheduled agents running unattended.
   */
  risk: 'low' | 'medium' | 'destructive';

  /**
   * Skip the confirmation step for this mutation. Reserved for writes whose
   * blast radius is a single field the user just asked to change. Requires an
   * explicit justification so the choice survives code review.
   */
  autoApprove?: { reason: string };
}

export interface ProcedureMeta {
  ai?: AiToolMeta;

  /**
   * Permission required to call this procedure. Enforced by
   * `requirePermission`, and re-checked against the narrower agent permission
   * set when the actor is an agent.
   */
  permission?: Permission;

  /** Rate limit bucket. Falls back to the default API bucket. */
  rateLimit?: 'api' | 'ai' | 'auth' | 'import';

  /** Publish this procedure in the generated OpenAPI document. */
  openapi?: {
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    path: string;
    summary: string;
  };
}
