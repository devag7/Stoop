import type { Database, Transaction } from '@stoop/db';
import type { RealtimeBus } from '@stoop/realtime';
import type { Role } from '@stoop/shared';
import type { PendingEvent } from './events.js';

/**
 * Who is making this call.
 *
 * Declared in `@stoop/shared` and re-exported here, because
 * `@stoop/auth` produces this shape and the procedure layer consumes it —
 * so neither can own it without one depending on the other. Re-exported rather
 * than moved silently: every consumer refers to these through this module, and
 * moving a definition should not move its address.
 */
import type { Actor, RequestInfo, Session } from '@stoop/shared';

export type { Actor, ActorKind, RequestInfo, Session } from '@stoop/shared';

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
 * `packages/server-core/src/ai/anthropic.ts`.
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

/**
 * How many calls a caller may make, and how long they wait when they have made
 * too many.
 *
 * An interface for the same reason `StorageSigner` is one: `packages/api`
 * decides *what* is limited and by how much, and `apps/server` decides where
 * the counter lives — in Valkey when there is one, so several replicas share a
 * budget, and in memory when there is not.
 */
export interface RateLimiter {
  /**
   * Record a call against `key`.
   *
   * Returns `retryAfter` in seconds when the caller is over, which is what
   * reaches them in the error — a number they can act on rather than "try
   * later".
   */
  check(
    key: string,
    limit: number,
    windowSeconds: number,
  ): Promise<{ allowed: boolean; retryAfter: number }>;
}

/** One email, in the shape `@stoop/mail` sends. */
export interface OutboundMail {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Makes a retried send a no-op on providers that support it. */
  idempotencyKey?: string;
}

/**
 * Sending email.
 *
 * An interface for the same reason `StorageSigner` is one: the procedure layer
 * decides *what* is sent and to whom, and `apps/server` decides which SMTP
 * server or provider carries it. Absent means the install has no email, and
 * every procedure that would send one falls back to showing a link instead.
 */
export interface MailSender {
  send(mail: OutboundMail): Promise<void>;
}

/**
 * Signs the short tickets the hosted edge accepts (`@stoop/realtime/ticket`).
 *
 * An interface for the same reason `StorageSigner` is one: the private key is
 * the server's to hold, and the procedure layer decides only who may have a
 * ticket for what. Absent on self-host, where the socket is the server's own
 * and reads the session cookie instead.
 */
export interface TicketIssuer {
  issue(
    claims: {
      aud: 'realtime' | 'collab';
      uid: string;
      sid: string;
      ws: string;
      doc?: string;
    },
    using: {
      /**
       * The request's own transaction, for anything the issuer checks (that the
       * sign-in is still live). Never the shared pool: a request that already
       * holds a connection and asks the pool for a second one deadlocks a small
       * pool as soon as every connection is held by such a request. The hosted
       * app runs three per instance, and its e2e run hung that way.
       */
      db: Transaction;
    },
  ): Promise<{ ticket: string; expiresAt: string }>;
}

/** Where a failure nobody can be told about is written down. Fastify's logger fits. */
export interface ProcedureLog {
  warn(details: Record<string, unknown>, message: string): void;
}

/**
 * Work that may only happen once the request's writes have committed.
 *
 * Sending an email, mostly: SMTP can take seconds, and a transaction held open
 * that long keeps the workspace's write counter locked for every other writer.
 */
export type AfterCommitTask = () => Promise<void> | void;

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
   * Request throttling.
   *
   * Optional, and absent means unlimited — which is every unit test and
   * `pnpm dev`. A limiter that could not be left out would make eight hundred
   * tests share a budget and fail in an order nobody could reproduce.
   */
  limits?: RateLimiter;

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

  /** See `MailSender`. */
  mailer?: MailSender;

  /** See `TicketIssuer`. Hosted only. */
  tickets?: TicketIssuer;

  /**
   * Hosted only: wake the job clock no later than `at`.
   *
   * The hosted edition has no timers of its own; the edge's Ticker calls the
   * app back when the next job is due, and otherwise checks once a minute.
   * A procedure that just made something due sooner (a scheduled message, a
   * reminder) calls this after commit through `wakeAt`, so it goes out on
   * time rather than up to a minute late. Self-host polls in-process and has
   * none.
   */
  wake?: (at: Date) => Promise<void>;

  /**
   * The address people reach this install at, for links that leave the app in
   * an email. `APP_URL`, with no trailing slash needed.
   */
  appUrl?: string;

  /** Absent in tests; a failed after-commit task is then dropped silently. */
  log?: ProcedureLog;

  /**
   * Set by the choke point (`authed`), never by a transport: the queue of work
   * for after the outermost transaction commits. See `WorkspaceContext`.
   */
  afterCommit?: (task: AfterCommitTask) => void;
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

  /**
   * Run `task` once this request's transaction has committed, and before the
   * response goes back.
   *
   * Never inside the transaction, so a slow mail server holds no locks; never
   * at all when the procedure fails and rolls back, so nobody is emailed about
   * an invitation that does not exist. A task that throws is logged and does
   * not fail the request: the write it followed has already landed.
   *
   * A task that needs to tell the caller how it went sets a field on the
   * object the procedure returned, which is still the response at that point
   * (`invitation.create` reports `emailed` this way).
   */
  afterCommit(task: AfterCommitTask): void;
}
