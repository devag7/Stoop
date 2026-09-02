import type { Database, Transaction } from '@sprintwire/db';
import type { RealtimeBus } from '@sprintwire/realtime';
import type { Role } from '@sprintwire/shared';
import type { PendingEvent } from './events.js';

/**
 * Who is making this call.
 *
 * `human`  — a person, through the web app or a personal API token.
 * `agent`  — the AI assistant, a scheduled agent, or Claude over MCP.
 *
 * The distinction is load-bearing. An agent always acts on behalf of a specific
 * user and never exceeds that user's role — but it is additionally bounded by a
 * narrower permission set (see `agentCan` in @sprintwire/shared). Both limits
 * are enforced here in the procedure layer, which is the only path to data.
 *
 * See docs/PROJECT.md §4 (the choke point) and §7 (rule 4).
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
   * Approval token from a prior confirm-before-write preview. Present only when
   * the caller has seen a diff and approved it. See §7 rule 3.
   */
  approvalToken?: string;
}

export interface Context {
  db: Database;
  session: Session | null;
  actor: Actor | null;
  request: RequestInfo;

  /**
   * Where committed changes are announced.
   *
   * Optional, and absent means no fan-out — a single process talking only to
   * itself, which is `pnpm dev` and every unit test. `apps/server` supplies a
   * Valkey-backed bus so that two app processes sharing one database also share
   * one view of what has changed.
   */
  bus?: RealtimeBus;

  /**
   * Where the choke point records the workspace sequence this request observed,
   * for the transport to hand back.
   *
   * A mutable holder rather than a return value because it has to cross a layer
   * that does not belong to any procedure: the HTTP adapter writes it onto a
   * response header, and threading it through eighty-five procedure signatures
   * to get there would make every one of them know about transports.
   */
  observed?: { seq?: number };
}

/**
 * Context after `workspaceProcedure` has run. The workspace and the caller's
 * role in it are resolved once, here, rather than re-queried by every
 * procedure.
 */
export interface WorkspaceContext extends Omit<Context, 'db'> {
  /**
   * A transaction, not a pool handle — and that is the point.
   *
   * `workspaceScoped` opens a transaction and sets the row-level security scope
   * on it, so every query a procedure makes is already constrained to this
   * workspace at the database level. The type says so explicitly: a procedure
   * cannot accidentally reach a connection without that scope, because there
   * isn't one in scope to reach.
   *
   * It also means a failed mutation rolls back cleanly rather than leaving a
   * half-applied write behind — but only because `workspaceScoped` makes it
   * so. tRPC catches what a resolver throws and returns a result object, so
   * nothing propagates out of the transaction callback on its own and Postgres
   * would otherwise commit the writes that landed before the failure. The
   * middleware rethrows to force the rollback. This sentence was here, and
   * false, for the whole of Phase 1.
   */
  db: Transaction;
  session: Session;
  actor: Actor;
  workspace: {
    id: string;
    slug: string;
  };
  role: Role;

  /**
   * Announce a change.
   *
   * Queued, not published. The choke point stamps the workspace's sequence
   * number inside this transaction and publishes only once it has committed —
   * so a procedure that fails after emitting publishes nothing, and a
   * subscriber can never be told about a write that has not landed. See
   * `events.ts`.
   */
  emit(event: PendingEvent): void;
}
