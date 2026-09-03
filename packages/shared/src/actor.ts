/**
 * Who is making a call.
 *
 * These live here rather than in `@sprintwire/api` because both the procedure
 * layer and `@sprintwire/auth` need them, and only one of those can depend on
 * the other. `@sprintwire/auth` resolves a request into this shape; the
 * procedure layer consumes it. Neither owns it, so it belongs to the package
 * both already share.
 *
 * Plain interfaces with no runtime and no Node dependency, which is what keeps
 * `@sprintwire/shared` importable from the browser bundle.
 *
 * `human` — a person, through the web app or a personal API token.
 * `agent`  — the AI assistant, a scheduled agent, or Claude over MCP.
 *
 * The distinction is load-bearing. An agent always acts on behalf of a specific
 * user and never exceeds that user's role — but is additionally bounded by the
 * narrower set `agentCan` allows. See docs/PROJECT.md §4 and §7.
 */

export type ActorKind = 'human' | 'agent';

export interface Actor {
  kind: ActorKind;
  userId: string;
  /**
   * For agents: what invoked them. Recorded on every audited action so an
   * operator can always answer "what caused this write?".
   */
  origin?: 'assistant' | 'mcp' | 'scheduled' | 'automation';
  /** For agents: the run this call belongs to, for audit-log correlation. */
  runId?: string;
}

export interface Session {
  userId: string;
  email: string;
  /** Present when the request resolved to a single workspace. */
  activeWorkspaceId?: string;
}

export interface RequestInfo {
  ip?: string;
  userAgent?: string;
  /**
   * The id of an `ai_approvals` row, from the `x-sprintwire-approval` header.
   *
   * Presenting one is a claim, not an authority. The choke point looks the row
   * up and checks that a person approved it, that it names this caller, that it
   * is for this procedure with these arguments, that it has not expired, and
   * that it has not already been spent — then spends it. See §7 rule 3.
   */
  approvalToken?: string;
}
