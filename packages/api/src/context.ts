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

/** AES-256-GCM output, as the `ai_keys` columns hold it. */
export interface SealedSecret {
  ciphertext: Buffer;
  iv: Buffer;
  /** Without it the ciphertext is malleable. Never optional. */
  authTag: Buffer;
  /** Which server master key sealed this. Drives rotation. */
  keyVersion: number;
}

/**
 * What a ciphertext is tied to.
 *
 * Every field here goes into the key derivation and into the GCM additional
 * data, so a ciphertext lifted out of one row and pasted into another fails to
 * open rather than quietly decrypting into somebody else's workspace. A
 * database backup is a plausible way for one row's bytes to end up in another
 * row, and "it decrypted" would be the only signal.
 */
export interface SecretBinding {
  /** `ai_keys.id`. Generated before the insert so it can be bound. */
  id: string;
  workspaceId: string;
  provider: string;
}

/**
 * Sealing and opening provider keys.
 *
 * An interface for the same reason `StorageSigner` is one: the master key is
 * `apps/server`'s to hold, and the procedure layer decides *which* secrets
 * exist and who may touch them without ever being handed the thing that
 * unlocks them. `packages/api` reads no environment variables, and this is what
 * keeps that true for the most sensitive one.
 */
export interface SecretSealer {
  seal(plaintext: string, binding: SecretBinding): SealedSecret;
  open(sealed: SealedSecret, binding: SecretBinding): string;
}

/* -------------------------------------------------------------------------- */
/*  Model providers                                                            */
/* -------------------------------------------------------------------------- */

/**
 * One block of a message.
 *
 * Anthropic's shape, because it is the one that represents tool use as content
 * rather than as a field beside it — which is what a tool loop actually needs
 * to replay a conversation. The OpenAI-shaped adapters translate to and from
 * it; translating in the other direction would mean losing ordering between
 * text and tool calls in the same turn.
 */
export type AiContent =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; toolUseId: string; content: string; isError?: boolean };

export interface AiMessage {
  role: 'user' | 'assistant';
  content: AiContent[];
}

/** A tool as the model sees it. Comes from the registry, never hand-written. */
export interface AiToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface AiUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface AiCompletionRequest {
  model: string;
  system?: string;
  messages: AiMessage[];
  tools?: AiToolDefinition[];
  maxTokens: number;
  temperature?: number;
  signal?: AbortSignal;
}

export interface AiCompletion {
  content: AiContent[];
  /**
   * Why the model stopped.
   *
   * `tool_use` is the one the loop turns on: it means the turn is not over and
   * the assistant is waiting for results. Collapsing it into "finished" is how
   * a tool loop silently becomes a single-shot call.
   */
  stopReason: 'end' | 'tool_use' | 'max_tokens' | 'other';
  usage: AiUsage;
  /** What the provider says it used, which is not always what was asked for. */
  model: string;
}

export interface AiEmbeddingRequest {
  model: string;
  input: string[];
  signal?: AbortSignal;
}

export interface AiEmbeddingResult {
  /** One vector per input, in the same order. */
  vectors: number[][];
  usage: AiUsage;
}

/**
 * One provider, already holding a credential.
 *
 * Not every provider does both. Anthropic has no embeddings endpoint at all, so
 * its `embed` refuses rather than pretending — see the note in
 * `apps/server/src/ai/anthropic.ts`.
 */
export interface AiProviderClient {
  complete(request: AiCompletionRequest): Promise<AiCompletion>;
  embed(request: AiEmbeddingRequest): Promise<AiEmbeddingResult>;
}

/** The credential the procedure layer opened, on its way to one request. */
export interface AiCredential {
  key: string;
  /** Base URL, deployment name, organisation id — whatever the adapter needs. */
  config: Record<string, unknown> | null;
}

/**
 * Where a provider request is made.
 *
 * An interface for the same reason `StorageSigner` is one: `packages/api`
 * decides who may spend a workspace's budget and on what, and `apps/server`
 * decides how bytes reach api.anthropic.com. The credential is passed per call
 * and is never held by the gateway — it belongs to a row, not to a process, and
 * revoking it has to take effect on the next call.
 */
export interface AiGateway {
  client(provider: string, credential: AiCredential): AiProviderClient;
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
   * Envelope encryption for bring-your-own provider keys.
   *
   * Optional in the type and required in practice: a procedure that needs it
   * refuses when it is absent rather than storing anything in the clear. Absent
   * is `pnpm dev` without `ENCRYPTION_MASTER_KEY` and every unit test that does
   * not exercise a key.
   */
  secrets?: SecretSealer;

  /**
   * Outbound requests to model providers.
   *
   * Optional and refused when absent, like `secrets`. Nothing in the procedure
   * layer knows what an HTTP request to a model provider looks like.
   */
  ai?: AiGateway;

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
