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
   * The id of an `ai_approvals` row, from the `x-sprintwire-approval` header.
   *
   * Presenting one is a claim, not an authority. The choke point looks the row
   * up and checks that a person approved it, that it names this caller, that it
   * is for this procedure with these arguments, that it has not expired, and
   * that it has not already been spent — then spends it. See §7 rule 3 and
   * `lib/approvals.ts`.
   *
   * Until Phase 4 this was checked only for being a non-empty string, so any
   * string authorised any mutation.
   */
  approvalToken?: string;
}

export interface StorageSigner {
  /** A URL the browser may PUT one object to, valid for minutes. */
  presignPut(key: string, contentType: string): Promise<string>;
  /** A URL the browser may GET one object from, valid for minutes. */
  presignGet(key: string): Promise<string>;
  /** Where the objects go. Recorded on the row so a bucket rename is visible. */
  bucket: string;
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
   * Object storage, as the two operations the procedure layer actually needs.
   *
   * An interface rather than an S3 client, so this package never depends on the
   * AWS SDK — the procedure layer decides *who* may upload and what the object
   * is called; `apps/server` decides how bytes reach the bucket.
   *
   * The bytes never pass through the procedure layer. A file goes browser →
   * storage directly with a short-lived signed URL, because streaming uploads
   * through tRPC would put a 50MB video on the same event loop as every board
   * query.
   */
  storage?: StorageSigner;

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
