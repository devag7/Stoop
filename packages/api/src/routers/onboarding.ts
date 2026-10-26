import {
  and,
  count,
  createGeneralChannel,
  eq,
  isNull,
  members,
  organizations,
  sql,
  workspaces,
} from '@sprintwire/db';
import { errors } from '@sprintwire/shared';
import { z } from 'zod';
import { protectedProcedure, router } from '../trpc.js';

/**
 * Getting a brand-new account into a usable state.
 *
 * Every other workspace procedure runs on `workspaceProcedure`, which resolves
 * the caller's membership before the handler runs. That is correct everywhere
 * except here: a user who has just signed up belongs to no workspace, so
 * requiring membership to create one is a closed loop — the account exists and
 * can reach nothing.
 *
 * So these run on `protectedProcedure`: authenticated, but not workspace-scoped.
 * The scoping they lose is replaced by the only rule that makes sense at this
 * point — you may act on yourself, and on nothing else. `ctx.actor.userId` is
 * set by the session and cannot be influenced by the caller.
 */

const slug = z
  .string()
  .trim()
  .min(2)
  .max(48)
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    'Use lowercase letters, numbers and single hyphens — for example "acme-product".',
  );

export const onboardingRouter = router({
  /**
   * What the app should show this user next.
   *
   * The client calls this immediately after sign-in to decide between the
   * workspace picker, a single workspace, or the create-your-first screen.
   * Doing it in one procedure keeps that decision on the server, so the answer
   * cannot disagree with what the user is actually permitted to see.
   */
  status: protectedProcedure
    .meta({
      unscoped: {
        reason:
          'Runs before the caller belongs to any workspace, so there is no role to check a permission against. Tenancy is enforced by the where clause below: it joins members on ctx.actor.userId, which the session sets and no input can influence, so the answer is the caller’s own memberships or nothing.',
      },
    })
    .query(async ({ ctx }) => {
      const rows = await ctx.db
        .select({
          id: workspaces.id,
          name: workspaces.name,
          slug: workspaces.slug,
          role: members.role,
        })
        .from(members)
        .innerJoin(workspaces, eq(members.workspaceId, workspaces.id))
        .where(
          and(
            eq(members.userId, ctx.actor.userId),
            isNull(members.deactivatedAt),
            isNull(workspaces.deletedAt),
          ),
        )
        .orderBy(workspaces.name);

      return {
        needsWorkspace: rows.length === 0,
        workspaces: rows,
      };
    }),

  /**
   * Create the caller's first workspace, along with the organization that
   * holds it.
   *
   * Deliberately refuses when the caller already belongs to one. Additional
   * workspaces go through `workspace.create`, which is permission-checked
   * against an existing membership. Without this guard, an authenticated user
   * could mint unlimited organizations from an endpoint whose whole
   * justification is that they have none.
   */
  createFirstWorkspace: protectedProcedure
    .meta({
      unscoped: {
        reason:
          'Creates the workspace a permission would be checked against, so there is nothing to check it in. What replaces it is the refusal below: the transaction counts the caller’s own live memberships first and conflicts if there are any, so this procedure can run exactly once per account and only ever for ctx.actor.userId.',
      },
    })
    .input(
      z.object({
        name: z.string().trim().min(1).max(120),
        slug,
        timezone: z.string().trim().min(1).max(64).default('UTC'),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.actor.userId;

      return ctx.db.transaction(async (tx) => {
        const [existing] = await tx
          .select({ n: count() })
          .from(members)
          .where(and(eq(members.userId, userId), isNull(members.deactivatedAt)));

        if ((existing?.n ?? 0) > 0) {
          throw errors.conflict(
            'You already belong to a workspace. Create additional ones from workspace settings.',
            { reason: 'already_onboarded' },
          );
        }

        const [slugTaken] = await tx
          .select({ n: count() })
          .from(workspaces)
          .where(eq(workspaces.slug, input.slug));

        if ((slugTaken?.n ?? 0) > 0) {
          throw errors.conflict(`The address "${input.slug}" is already taken. Try another.`, {
            reason: 'slug_taken',
            field: 'slug',
          });
        }

        const [organization] = await tx
          .insert(organizations)
          .values({ name: input.name, slug: input.slug })
          .returning({ id: organizations.id });

        if (!organization) throw errors.internal('organization insert returned no row');

        const [workspace] = await tx
          .insert(workspaces)
          .values({
            organizationId: organization.id,
            name: input.name,
            slug: input.slug,
            timezone: input.timezone,
            createdById: userId,
          })
          .returning({ id: workspaces.id, slug: workspaces.slug, name: workspaces.name });

        if (!workspace) throw errors.internal('workspace insert returned no row');

        // `members` is policed by row-level security, and this procedure runs on
        // `protectedProcedure`, which sets no scope — there is no workspace to
        // scope to until the line above creates one. Without this the insert is
        // rejected by the policy and a brand-new account can never make its
        // first workspace: the one flow that has no way around it.
        //
        // Transaction-local, like everywhere else, so it cannot outlive the
        // request on a pooled connection.
        await tx.execute(sql`select set_config('sprintwire.workspace_id', ${workspace.id}, true)`);

        // The creator owns it. Same transaction as the workspace itself, so a
        // failure here can never leave an ownerless workspace behind — which
        // nothing in the product can recover from.
        await tx.insert(members).values({
          workspaceId: workspace.id,
          userId,
          role: 'owner',
        });

        // A first workspace with no channel is a blank screen. #general is
        // where the creator lands, and where everyone they invite will be.
        await createGeneralChannel(tx, { workspaceId: workspace.id, ownerId: userId });

        return workspace;
      });
    }),
});
