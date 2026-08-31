import { AppError, type Permission, agentCan, can, errors } from '@sprintwire/shared';
import { TRPCError, initTRPC } from '@trpc/server';
import superjson from 'superjson';
import type { ZodError } from 'zod';
import type { Context, WorkspaceContext } from './context.js';
import type { ProcedureMeta } from './meta.js';

/**
 * The choke point.
 *
 * Every read and write in SprintWire passes through this file — from the web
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

/** Rejects anonymous callers. */
const authed = middleware(({ ctx, next }) => {
  if (!ctx.session || !ctx.actor) {
    throw new TRPCError({ code: 'UNAUTHORIZED', cause: errors.unauthenticated() });
  }
  return next({ ctx: { ...ctx, session: ctx.session, actor: ctx.actor } });
});

/**
 * Resolves the workspace and the caller's role in it, once, for the whole
 * request. Membership is checked here so no downstream procedure has to
 * remember to — forgetting is how tenancy bugs happen.
 */
const workspaceScoped = middleware(async ({ ctx, next, input }) => {
  const { session, actor } = ctx;
  // Narrowed into locals rather than asserted with `!`. An optional chain here
  // would be worse than the assertion: `actor?.userId` yields undefined and
  // silently queries for a member with no user, which fails open-ish instead of
  // loudly. Authorization code should never have a path that degrades quietly.
  if (!session || !actor) {
    throw new TRPCError({ code: 'UNAUTHORIZED', cause: errors.unauthenticated() });
  }

  const workspaceId = resolveWorkspaceId(input, session.activeWorkspaceId);
  if (!workspaceId) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      cause: new AppError('VALIDATION_FAILED', 'No workspace was specified for this request.'),
    });
  }

  const membership = await ctx.db.query.members.findFirst({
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

  return next({
    ctx: {
      ...ctx,
      session,
      actor,
      workspace: membership.workspace,
      role: membership.role,
    } satisfies WorkspaceContext,
  });
});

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
const requirePermission = middleware(({ ctx, meta, next }) => {
  const permission = meta?.permission;
  if (!permission) return next();

  const wsCtx = ctx as WorkspaceContext;
  const allowed =
    wsCtx.actor.kind === 'agent' ? agentCan(wsCtx.role, permission) : can(wsCtx.role, permission);

  if (!allowed) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      cause: errors.forbidden(describePermission(permission, wsCtx.actor.kind)),
    });
  }
  return next();
});

function describePermission(permission: Permission, actor: 'human' | 'agent'): string {
  const action = permission.replace(':', ' ').replace(/_/g, ' ');
  return actor === 'agent'
    ? `${action} — the assistant is not allowed to do this, even on your behalf`
    : action;
}

/**
 * Confirm-before-write (§7 rule 3).
 *
 * When an agent calls a mutation, the call does not execute on first contact.
 * It returns a diff for the caller to approve, and only runs once that approval
 * comes back as a token. Human callers are unaffected — they already confirmed
 * by clicking the thing.
 */
const confirmable = middleware(({ ctx, meta, next }) => {
  const ai = meta?.ai;
  if (!ai?.mutation) return next();
  if (ctx.actor?.kind !== 'agent') return next();

  const preApproved = ai.autoApprove !== undefined && ai.risk === 'low';
  if (preApproved) return next();

  if (!ctx.request.approvalToken) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      cause: errors.confirmationRequired('This change needs your approval before it runs.', {
        tool: ai.description,
        risk: ai.risk,
      }),
    });
  }
  return next();
});

/* -------------------------------------------------------------------------- */
/* Procedures                                                                  */
/* -------------------------------------------------------------------------- */

/** Unauthenticated. Sign-in, health, public share links. */
export const publicProcedure = t.procedure;

/** Authenticated, but not yet scoped to a workspace. */
export const protectedProcedure = t.procedure.use(authed);

/**
 * The default for almost everything.
 *
 * Authenticated, scoped to a workspace, permission-checked, and — for agents —
 * gated behind confirmation. Reach for this unless you have a specific reason
 * not to.
 */
export const workspaceProcedure = t.procedure
  .use(authed)
  .use(workspaceScoped)
  .use(requirePermission)
  .use(confirmable);
