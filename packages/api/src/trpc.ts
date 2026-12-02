import { type Transaction, bumpWorkspaceEventSeq, readWorkspaceEventSeq, sql } from '@stoop/db';
import type { RealtimeEvent } from '@stoop/realtime';
import {
  AppError,
  type ErrorCode,
  type Permission,
  RATE_LIMITS,
  type Role,
  agentCan,
  can,
  errors,
} from '@stoop/shared';
import { TRPCError, initTRPC } from '@trpc/server';
import type { TRPC_ERROR_CODE_KEY } from '@trpc/server/rpc';
import superjson from 'superjson';
import type { ZodError } from 'zod';
import type { AfterCommitTask, Context, ProcedureLog, WorkspaceContext } from './context.js';
import { createEventCollector, publishAll } from './events.js';
import { fingerprintArgs, spendApproval } from './lib/approvals.js';
import type { ProcedureMeta } from './meta.js';

/**
 * The choke point.
 *
 * Every read and write in Stoop passes through this file — from the web
 * app, the AI agent runtime, Claude over MCP, the REST facade, and the
 * importers. There is no second path to the database.
 *
 * That is what makes the security model structural rather than advisory: the
 * agent cannot reach data the user cannot reach, because it is calling the same
 * procedures through the same middleware. See docs/PROJECT.md §4.
 */

const t = initTRPC
  .context<Context>()
  .meta<ProcedureMeta>()
  .create({
    transformer: superjson,
    errorFormatter({ shape, error }) {
      const cause = error.cause;

      // Our own typed errors carry a user-facing message and a stable code.
      // They pass through intact — the message was written to be read.
      if (cause instanceof AppError) {
        return {
          ...shape,
          message: cause.message,
          data: { ...shape.data, ...cause.toJSON() },
        };
      }

      // Zod failures are handed back field-by-field. The agent uses exactly
      // this payload to correct its arguments and retry (§7 rule 1), so the
      // detail here is load-bearing, not just developer convenience.
      if (error.code === 'BAD_REQUEST' && isZodError(cause)) {
        return {
          ...shape,
          message: 'Some values were not valid.',
          data: {
            ...shape.data,
            code: 'VALIDATION_FAILED',
            fieldErrors: cause.flatten().fieldErrors,
          },
        };
      }

      // Anything else is a failure we did not anticipate — a driver error, a
      // constraint violation, a bug. Its message is for the log, not the
      // caller: a Postgres failure's message is the full query *and its
      // parameters*, and tRPC only strips the stack in production, not the
      // message. It is already logged in full on the server with the request
      // it belongs to, so the client gets a sentence and the code.
      if (error.code === 'INTERNAL_SERVER_ERROR') {
        return {
          ...shape,
          message: 'Something went wrong on our side. It has been logged.',
        };
      }

      return shape;
    },
  });

function isZodError(cause: unknown): cause is ZodError {
  return cause instanceof Error && cause.name === 'ZodError';
}

export const router = t.router;
export const middleware = t.middleware;
export const mergeRouters = t.mergeRouters;
export const createCallerFactory = t.createCallerFactory;

/* -------------------------------------------------------------------------- */
/* Middleware                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * How a typed error becomes a transport code.
 *
 * `errors.notFound()` returns an `AppError`, and an `AppError` is not a
 * `TRPCError` — so tRPC treats it as an unhandled fault and codes it
 * `INTERNAL_SERVER_ERROR`. Every domain error in the product went out as a 500:
 * a non-member probing a workspace, a duplicate slug, a stale write. The
 * message survived, because `errorFormatter` reads the cause, which is why this
 * never looked broken from the UI — but the status was wrong for all of them,
 * `onError` logged each one as a fault worth waking someone for, and §9's
 * "non-members get NOT_FOUND, not FORBIDDEN" was indistinguishable on the wire
 * from "the server fell over".
 *
 * Mapping it here rather than at 98 throw sites is the point: a router says
 * what went wrong, and the choke point decides how that reaches a client — over
 * tRPC now, and over the REST facade and MCP later, from this one table.
 */
const TRPC_CODE: Record<ErrorCode, TRPC_ERROR_CODE_KEY> = {
  UNAUTHENTICATED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  VALIDATION_FAILED: 'BAD_REQUEST',
  RATE_LIMITED: 'TOO_MANY_REQUESTS',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  AI_PROVIDER_ERROR: 'BAD_GATEWAY',
  AI_KEY_MISSING: 'PRECONDITION_FAILED',
  AI_BUDGET_EXHAUSTED: 'PAYMENT_REQUIRED',
  // Confirm-before-write (§7 rule 3). `AppError` carries 428 and that is what
  // the REST facade and MCP will send; tRPC has no 428 in its table, so over
  // tRPC this is a 412 and the `AI_CONFIRMATION_REQUIRED` code in the payload
  // is what a client keys on. This comment claimed 428 for both until Phase 4.
  AI_CONFIRMATION_REQUIRED: 'PRECONDITION_FAILED',
  IMPORT_FAILED: 'UNPROCESSABLE_CONTENT',
  INTERNAL: 'INTERNAL_SERVER_ERROR',
};

/**
 * Applied to every base procedure below, outermost, so it sees what any
 * middleware or resolver threw.
 *
 * By the time `next()` resolves, tRPC has already caught and wrapped the throw,
 * so the `AppError` is the `cause` rather than the error itself. Rewriting the
 * code and keeping that cause is what lets `errorFormatter` go on serialising
 * the same client-safe payload.
 */
const typedErrors = middleware(async ({ next }) => {
  const result = await next();
  if (result.ok) return result;

  const cause = result.error.cause;
  if (!(cause instanceof AppError)) return result;
  // Already coded by whoever threw it — `assertPermission` and friends raise a
  // TRPCError directly and should not be second-guessed here.
  if (result.error.code !== 'INTERNAL_SERVER_ERROR' || cause.code === 'INTERNAL') return result;

  return {
    ...result,
    error: new TRPCError({ code: TRPC_CODE[cause.code], message: cause.message, cause }),
  };
});

/**
 * Carries a failed result out of a transaction, by way of a rollback.
 *
 * tRPC catches whatever a resolver throws and hands the middleware chain a
 * `{ ok: false }` result instead. Nothing propagates. So a middleware that
 * wrapped `next()` in `db.transaction(...)` — which is exactly what the two
 * below do — saw its callback *return normally* on failure, and Postgres
 * committed. A mutation that wrote three rows and threw on the fourth kept the
 * three, and `WorkspaceContext` has been documenting the opposite since Phase 1.
 *
 * Throwing this is what makes the rollback happen; catching it on the way out
 * is what stops a deliberate rollback from being reported as a crash. The
 * caller still receives the original failure, unchanged.
 */
class Rollback extends Error {
  constructor() {
    super('stoop: rolling back a failed procedure');
    this.name = 'Rollback';
  }
}

/**
 * What each `.meta({ rateLimit })` bucket costs.
 *
 * The numbers have been in `RATE_LIMITS` since Phase 1 and nothing read them,
 * which is the whole reason this middleware exists. `ai.complete` spends the
 * workspace's own money on every call, and until now any member holding
 * `ai:use` could call it in a loop — the limit was declared on the procedure,
 * documented in the constants, and enforced nowhere.
 *
 * Fixed windows rather than sliding. A sliding window is fairer at the
 * boundary and needs either a sorted set per caller or a second counter, and
 * the failure it prevents — twice the limit across two adjacent windows — is
 * not a failure worth that at these numbers.
 */
const BUCKETS = {
  api: { limit: RATE_LIMITS.apiPerMinute, windowSeconds: 60 },
  ai: { limit: RATE_LIMITS.aiRequestsPerMinute, windowSeconds: 60 },
  auth: { limit: RATE_LIMITS.authAttemptsPerMinute, windowSeconds: 60 },
  import: { limit: RATE_LIMITS.importJobsPerHour, windowSeconds: 3600 },
} as const;

/**
 * Counts a call before anything opens a transaction.
 *
 * Placed before `authed` deliberately. Both `authed` and `workspaceScoped`
 * begin a transaction, so limiting further down would let a flood take a
 * connection from the pool for every request it was about to refuse — which is
 * the shape of an outage caused by the thing meant to prevent one.
 *
 * `ctx.actor` is already resolved by the transport, so the key is the person
 * rather than an address: two people behind one office NAT are not one caller,
 * and one person on a laptop and a phone is.
 */
const rateLimited = middleware(async ({ ctx, meta, next }) => {
  const { limits, actor } = ctx;

  // No limiter configured, or nobody to attribute the call to. An anonymous
  // caller is refused by `authed` a line later; counting it here would let an
  // unauthenticated flood exhaust a real user's budget.
  if (!limits || !actor) return next();

  const bucket = BUCKETS[meta?.rateLimit ?? 'api'];
  const { allowed, retryAfter } = await limits.check(
    `${meta?.rateLimit ?? 'api'}:${actor.userId}`,
    bucket.limit,
    bucket.windowSeconds,
  );

  if (!allowed) {
    throw new TRPCError({ code: 'TOO_MANY_REQUESTS', cause: errors.rateLimited(retryAfter) });
  }

  return next();
});

/**
 * Rejects anonymous callers, and puts the caller's identity where row-level
 * security can see it.
 *
 * `members` admits a row when the workspace scope matches OR the row belongs to
 * this user (migration 0002). That second clause is what lets the two
 * procedures that run before a workspace is known — "which workspaces am I in?"
 * and "resolve this slug" — read anything at all.
 *
 * Like the workspace scope, this is transaction-local: a session-level setting
 * would outlive the request on a pooled connection and hand the next caller
 * someone else's identity.
 */
const authed = middleware(async ({ ctx, next }) => {
  const { session, actor } = ctx;
  if (!session || !actor) {
    throw new TRPCError({ code: 'UNAUTHORIZED', cause: errors.unauthenticated() });
  }

  // This is the outermost transaction, so this is where "after commit" means
  // it. `workspaceScoped` opens its own inside this one, and that is only a
  // savepoint: when it finishes nothing has committed yet, and every lock it
  // took (the workspace write counter's among them) is still held.
  const tasks: AfterCommitTask[] = [];
  const afterCommit = (task: AfterCommitTask) => {
    tasks.push(task);
  };

  // Named so its return type can be referred to below. The context tRPC hands
  // downstream is inferred from this call, and an explicit annotation anywhere
  // on the way out erases it — every procedure then sees the unnarrowed context
  // and nothing compiles.
  const call = (tx: Transaction) => next({ ctx: { ...ctx, db: tx, session, actor, afterCommit } });

  let outcome: Awaited<ReturnType<typeof call>> | undefined;

  try {
    const result = await ctx.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('stoop.user_id', ${actor.userId}, true)`);
      outcome = await call(tx);
      if (!outcome.ok) throw new Rollback();
      return outcome;
    });
    await runAfterCommit(tasks, ctx.log);
    return result;
  } catch (error) {
    if (error instanceof Rollback && outcome) return outcome;
    throw error;
  }
});

/**
 * Run what a request queued for after its commit, one at a time, in order.
 *
 * A failure is written down and the rest still run: the request's writes have
 * landed, and turning that into an error would tell the caller a change failed
 * that did not.
 */
async function runAfterCommit(tasks: AfterCommitTask[], log: ProcedureLog | undefined) {
  for (const task of tasks) {
    try {
      await task();
    } catch (error) {
      log?.warn(
        { error: error instanceof Error ? error.message : String(error) },
        'stoop: work queued after a commit failed',
      );
    }
  }
}

/**
 * Resolves the workspace and the caller's role in it, once, for the whole
 * request. Membership is checked here so no downstream procedure has to
 * remember to — forgetting is how tenancy bugs happen.
 */
const workspaceScoped = middleware(async ({ ctx, next, getRawInput, type }) => {
  const { session, actor } = ctx;
  // Narrowed into locals rather than asserted with `!`. An optional chain here
  // would be worse than the assertion: `actor?.userId` yields undefined and
  // silently queries for a member with no user, which fails open-ish instead of
  // loudly. Authorization code should never have a path that degrades quietly.
  if (!session || !actor) {
    throw new TRPCError({ code: 'UNAUTHORIZED', cause: errors.unauthenticated() });
  }

  // `getRawInput()`, not the middleware's `input`.
  //
  // tRPC populates `input` in the parser middleware that `.input()` installs,
  // and that middleware sits *after* this one — every procedure declares its
  // schema on top of `workspaceProcedure`, not underneath it. So `input` is
  // always `undefined` here, and reading it meant every workspace-scoped call
  // fell through to `session.activeWorkspaceId`, which nothing writes. The
  // result was a 400 on every request from a real client while the unit suite
  // stayed green, because its contexts all carry an active workspace.
  //
  // Raw means unvalidated, which is fine and is the reason the shape is checked
  // below rather than trusted: claiming a workspace grants nothing on its own —
  // the membership query is what authorizes, and it runs regardless.
  const workspaceId = resolveWorkspaceId(await getRawInput(), session.activeWorkspaceId);
  if (!workspaceId) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      cause: errors.invalid('No workspace was specified for this request.'),
    });
  }

  // The policies cast this setting to `uuid`. Checking the shape here turns
  // `invalid input syntax for type uuid` — raised from inside whichever query
  // happens to run first, naming nothing useful — into an error about the
  // argument the caller actually got wrong. Same guard, same reason, as
  // `withWorkspaceScope` in @stoop/db.
  if (!UUID_PATTERN.test(workspaceId)) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      cause: errors.invalid('That workspace id is not a valid identifier.', {
        field: 'workspaceId',
      }),
    });
  }

  // The whole request runs inside one transaction with the row-level security
  // scope set on it, and `ctx.db` downstream is that transaction.
  //
  // The order here is deliberate and looks backwards at first glance: the scope
  // is set to the *claimed* workspace before membership has been checked. That
  // is safe, because claiming a workspace grants nothing — the membership query
  // below still filters on `actor.userId`, so a non-member finds no row and is
  // refused before any procedure runs. Doing it the other way round cannot
  // work: `members` is itself policed, so an unscoped lookup returns nothing
  // and every request 404s.
  //
  // `set_config(..., true)` is transaction-local. On a pooled connection a
  // session-level setting would outlive the request and leak one tenant's scope
  // into the next one's query.
  // Queued here rather than in each procedure, so "publish only what committed"
  // is a property of the choke point instead of eighty-five separate habits.
  const collector = createEventCollector({
    workspaceId,
    ...(actor.kind === 'human' ? { actorId: actor.userId } : {}),
    // What caused this, when it was not a person at a keyboard. The automation
    // engine reads it to refuse anything an automation caused, which is what
    // makes a rule that reacts to its own writes impossible.
    ...(actor.origin ? { actorOrigin: actor.origin } : {}),
  });

  // See the note in `authed`: naming the call is what keeps the narrowed
  // context inferable through a try/catch.
  // The procedure's own after-commit work, run after its events go out.
  const tasks: AfterCommitTask[] = [];

  const call = (tx: Transaction, workspace: WorkspaceContext['workspace'], role: Role) =>
    next({
      ctx: {
        ...ctx,
        db: tx,
        session,
        actor,
        workspace,
        role,
        emit: collector.emit,
        afterCommit: (task: AfterCommitTask) => {
          tasks.push(task);
        },
      } satisfies WorkspaceContext,
    });

  let outcome: Awaited<ReturnType<typeof call>> | undefined;
  let committed: RealtimeEvent[] = [];

  try {
    const result = await ctx.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('stoop.workspace_id', ${workspaceId}, true)`);

      const membership = await tx.query.members.findFirst({
        where: (m, { and, eq, isNull }) =>
          and(
            eq(m.workspaceId, workspaceId),
            eq(m.userId, actor.userId),
            // A deactivated member keeps their row for attribution on past work,
            // but loses access immediately.
            isNull(m.deactivatedAt),
          ),
        with: { workspace: { columns: { id: true, slug: true } } },
      });

      // Deliberately "not found" rather than "forbidden": a non-member should not
      // be able to learn that a workspace exists by probing its id.
      if (!membership?.workspace) {
        throw new TRPCError({ code: 'NOT_FOUND', cause: errors.notFound('workspace') });
      }

      // A read observes the counter *before* it reads anything else.
      //
      // Under READ COMMITTED each statement takes its own snapshot, so reading
      // the counter afterwards could return a number newer than the rows just
      // read — telling a client its data is fresher than it is, which is the
      // one direction that makes it render something stale. Reading first can
      // only under-report, and the cost of under-reporting is one refetch.
      if (type === 'query' && ctx.observed) {
        observe(ctx.observed, await readSeq(tx, workspaceId));
      }

      outcome = await call(tx, membership.workspace, membership.role);

      // A procedure that failed halfway must leave nothing behind. See the note
      // on `Rollback`: without this the callback returns normally and Postgres
      // commits whatever the resolver managed to write before it threw.
      if (!outcome.ok) throw new Rollback();

      // Bumped last, and only when there is something to announce.
      //
      // The update holds a row lock until commit, which is exactly what makes
      // these numbers commit-ordered — and also what serialises writes within a
      // workspace. Doing it here rather than at the top of the transaction is
      // the difference between holding that lock for one statement and holding
      // it for the whole procedure.
      if (collector.size > 0) {
        const seq = await bumpSeq(tx, workspaceId);
        committed = collector.stamp(seq);
        if (ctx.observed) observe(ctx.observed, seq);
      }

      return outcome;
    });

    // Published only once the request has committed, which is not yet: this
    // transaction is a savepoint inside `authed`'s, so it is handed to that one
    // to run after the real commit. Inside the transaction a subscriber could
    // read a change that had not landed, and if it then rolled back, one that
    // never would. Until Oct 29 this published here, before the commit.
    const afterwards = async () => {
      await publishAll(ctx.bus, committed, (error, event) => {
        // The type and topic say which screens went stale; the payload stays
        // out of the log, since it can carry message text.
        ctx.log?.warn(
          {
            error: error instanceof Error ? error.message : String(error),
            type: event.type,
            topic: event.topic,
          },
          'stoop: a realtime event was not delivered',
        );
      });
      await runAfterCommit(tasks, ctx.log);
    };
    // Always set behind `authed`; without it, this transaction is the outer one.
    if (ctx.afterCommit) ctx.afterCommit(afterwards);
    else await afterwards();
    return result;
  } catch (error) {
    if (error instanceof Rollback && outcome) return outcome;
    throw error;
  }
});

/**
 * Record the counter this request saw, keeping the highest.
 *
 * One HTTP request can carry a batch, and every call in it runs this middleware
 * against the same context. Overwriting would let a query that observed 4 land
 * after a mutation that was given 5 and report the request as older than the
 * write it just performed — the client would then treat its own change as stale
 * and refetch forever.
 */
function observe(observed: { seq?: number }, seq: number): void {
  observed.seq = Math.max(observed.seq ?? 0, seq);
}

/** The workspace's current write counter, or 0 before its first write. */
const readSeq = readWorkspaceEventSeq;

/** Take the next number for this workspace. The implementation is shared with the server's timer. */
async function bumpSeq(tx: Transaction, workspaceId: string): Promise<number> {
  try {
    return await bumpWorkspaceEventSeq(tx, workspaceId);
  } catch (error) {
    throw errors.internal(
      error instanceof Error ? error.message : 'the workspace write counter failed',
    );
  }
}

/** Mirrors the check in `withWorkspaceScope`; see the call site for why it is here. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveWorkspaceId(input: unknown, fallback: string | undefined): string | undefined {
  if (input && typeof input === 'object' && 'workspaceId' in input) {
    const value = (input as { workspaceId: unknown }).workspaceId;
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return fallback;
}

/**
 * Enforces the permission declared in `.meta({ permission })`.
 *
 * When the actor is an agent this uses `agentCan`, which is strictly narrower
 * than the user's own rights: an agent cannot delete a workspace, rotate keys,
 * or manage members even when acting for an owner. A model misreading an
 * instruction should not be able to do irreversible administrative damage.
 */
function assertPermission(
  actor: { kind: 'human' | 'agent' },
  role: Role,
  permission: Permission | undefined,
): void {
  if (!permission) return;

  const allowed = actor.kind === 'agent' ? agentCan(role, permission) : can(role, permission);

  if (!allowed) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      cause: errors.forbidden(describePermission(permission, actor.kind)),
    });
  }
}

function describePermission(permission: Permission, actor: 'human' | 'agent'): string {
  const action = permission.replace(':', ' ').replace(/_/g, ' ');
  return actor === 'agent'
    ? `${action} — the assistant is not allowed to do this, even on your behalf`
    : action;
}

/**
 * Confirm-before-write (§7 rule 3).
 *
 * When an agent calls a mutation it does not execute on first contact. The
 * agent records what it intends to do with `ai.propose`, a person approves that
 * exact proposal with `ai.approve`, and the call then carries the approval's id
 * back here — where this checks that the approval is for this procedure, these
 * arguments and this person, and spends it. Human callers are unaffected; they
 * already confirmed by clicking the thing.
 *
 * This used to be four lines that checked `approvalToken` was a non-empty
 * string. Nothing minted one, no transport ever populated it, and the two tests
 * covering it passed the literal `'approved'` — so any string approved any
 * mutation, and the string did not have to have anything to do with the call it
 * was approving. The rule was documented, wired end to end, and absent.
 *
 * The arguments are read with `getRawInput()` for the reason `workspaceScoped`
 * gives at length: the parser middleware that populates `input` is installed by
 * `.input()`, which every procedure declares *on top of* this one. Raw is also
 * the right thing to fingerprint — what gets approved should be what was sent,
 * not what a schema made of it.
 */
async function requireApproval(opts: {
  ctx: WorkspaceContext;
  path: string;
  meta: ProcedureMeta | undefined;
  getRawInput: () => Promise<unknown>;
}): Promise<void> {
  const { ctx, path, meta } = opts;
  const ai = meta?.ai;

  if (!ai?.mutation) return;
  if (ctx.actor.kind !== 'agent') return;

  // `risk: 'low'` is checked as well as the flag itself, so that raising a
  // procedure's risk withdraws its exemption automatically. An `autoApprove`
  // left behind on a mutation that grew teeth is exactly the review this
  // codebase would miss.
  if (ai.autoApprove !== undefined && ai.risk === 'low') return;

  const token = ctx.request.approvalToken;
  if (!token) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      cause: errors.confirmationRequired(
        'This change needs approval before it runs. Propose it with ai.propose and wait for the user.',
        { reason: 'no_approval', tool: ai.description, path, risk: ai.risk },
      ),
    });
  }

  await spendApproval({
    db: ctx.db,
    token,
    workspaceId: ctx.workspace.id,
    userId: ctx.actor.userId,
    path,
    fingerprint: fingerprintArgs(await opts.getRawInput()),
  });
}

/* -------------------------------------------------------------------------- */
/* Procedures                                                                  */
/* -------------------------------------------------------------------------- */

/** Unauthenticated. Sign-in, health, public share links. */
export const publicProcedure = t.procedure.use(typedErrors);

/** Authenticated, but not yet scoped to a workspace. */
export const protectedProcedure = t.procedure.use(typedErrors).use(rateLimited).use(authed);

/**
 * The default for almost everything.
 *
 * Authenticated, scoped to a workspace, permission-checked, and — for agents —
 * gated behind confirmation. Reach for this unless you have a specific reason
 * not to.
 */
export const workspaceProcedure = t.procedure
  .use(typedErrors)
  .use(rateLimited)
  .use(authed)
  .use(workspaceScoped)
  // Inlined rather than defined as standalone middleware: `workspaceScoped`
  // narrows `ctx.db` from a pool handle to a transaction, and a middleware
  // declared against the root context no longer matches the chain after that.
  // Inlining lets these infer the context they actually receive.
  .use(async ({ ctx, meta, path, getRawInput, next }) => {
    assertPermission(ctx.actor, ctx.role, meta?.permission);
    await requireApproval({ ctx, path, meta, getRawInput });
    return next();
  });
