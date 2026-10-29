import { acceptInvitation, inviteMember, revokeInvitation } from '@stoop/auth';
import { and, desc, eq, invitations, sql, users, workspaces } from '@stoop/db';
import { invitationEmail } from '@stoop/mail/templates';
import { errors } from '@stoop/shared';
import { z } from 'zod';

import { protectedProcedure, router, workspaceProcedure } from '../trpc.js';

/**
 * Bringing people into a workspace.
 *
 * The mechanics — a random token stored only as a digest, a seven-day life, one
 * live invitation per address, acceptance bound to the invited email — have
 * lived in `@stoop/auth` since the schema was written. Nothing called them,
 * so a workspace had no way to gain a second member except by editing the
 * database. This is that call.
 *
 * ## The link is the delivery, and email carries it when there is email
 *
 * `create` returns the token once, so the inviting admin can always pass the
 * link on however they like: a stock install has no mail server. When one is
 * set up, the same link is also emailed to the invited address, after the
 * invitation has committed, and `emailed` says whether that worked. The token
 * is never readable again: the digest is what is stored, and a list endpoint
 * that could show the link would make every admin a way to recover any
 * outstanding invitation.
 *
 * Every procedure here is administrative and none is offered to the assistant.
 * Adding a person to a workspace is not an action a model should take on a
 * request somebody typed into chat.
 */

const uuid = z.string().uuid();
const invitableRole = z.enum(['guest', 'member', 'admin', 'owner']);

const SUMMARY = {
  id: invitations.id,
  email: invitations.email,
  role: invitations.role,
  status: invitations.status,
  expiresAt: invitations.expiresAt,
  createdAt: invitations.createdAt,
  invitedById: invitations.invitedById,
} as const;

export const invitationRouter = router({
  list: workspaceProcedure
    .meta({
      permission: 'workspace:manage_members',
      ai: {
        expose: false,
        description: 'List pending invitations to this workspace. Administrative; not for agents.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional() }))
    .query(async ({ ctx }) => {
      const rows = await ctx.db
        .select(SUMMARY)
        .from(invitations)
        .where(
          and(eq(invitations.workspaceId, ctx.workspace.id), eq(invitations.status, 'pending')),
        )
        .orderBy(desc(invitations.createdAt));

      // Expiry is read here rather than swept. A pending row past its date is
      // not usable, and listing it as outstanding would invite somebody to
      // re-send a link that no longer works.
      const now = Date.now();
      return {
        invitations: rows.filter((row) => row.expiresAt.getTime() > now),
        // Whether `create` will email the link, so the screen can say so
        // before anyone invites.
        sendsEmail: Boolean(ctx.mailer && ctx.appUrl),
      };
    }),

  create: workspaceProcedure
    .meta({
      permission: 'workspace:manage_members',
      ai: {
        expose: false,
        description: 'Invite a person to this workspace by email. Administrative; not for agents.',
        mutation: true,
        risk: 'medium',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        email: z.string().trim().toLowerCase().email().max(320),
        role: invitableRole.default('member'),
        message: z.string().trim().max(1000).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // Only an owner makes another owner. An admin who could invite an owner
      // could promote themselves by inviting a second account.
      if (input.role === 'owner' && ctx.role !== 'owner') {
        throw errors.forbidden('invite an owner — only an owner can');
      }

      const result = await inviteMember(ctx.db as never, {
        workspaceId: ctx.workspace.id,
        email: input.email,
        role: input.role,
        invitedById: ctx.actor.userId,
        ...(input.message ? { message: input.message } : {}),
      });

      // The token leaves the server here, to the admin who asked for it, and in
      // the email to the invited address. It is not logged, not stored, and
      // not returned by `list`.
      const response = {
        invitation: {
          id: result.invitation.id,
          email: result.invitation.email,
          role: result.invitation.role,
          expiresAt: result.invitation.expiresAt,
        },
        token: result.token,
        /** Set once the email has gone, after the commit. */
        emailed: false,
      };

      const { mailer, appUrl } = ctx;
      if (mailer && appUrl) {
        // Read now, inside the transaction and its scope; sent after it.
        const [inviter] = await ctx.db
          .select({ name: users.name })
          .from(users)
          .where(eq(users.id, ctx.actor.userId))
          .limit(1);
        const [workspace] = await ctx.db
          .select({ name: workspaces.name })
          .from(workspaces)
          .where(eq(workspaces.id, ctx.workspace.id))
          .limit(1);

        const { invitation } = response;
        ctx.afterCommit(async () => {
          try {
            const mail = invitationEmail({
              product: 'Stoop',
              inviterName: inviter?.name ?? 'Someone',
              workspaceName: workspace?.name ?? 'a workspace on Stoop',
              acceptUrl: `${appUrl.replace(/\/+$/, '')}/invite/${ctx.workspace.id}/${result.token}`,
              expiresInDays: Math.max(
                1,
                Math.round((invitation.expiresAt.getTime() - Date.now()) / 86_400_000),
              ),
            });
            await mailer.send({
              to: invitation.email,
              ...mail,
              idempotencyKey: `invitation:${invitation.id}`,
            });
            response.emailed = true;
          } catch (error) {
            // The invitation stands and the admin still has the link; the
            // screen says it was not emailed. Neither address nor token is
            // logged.
            ctx.log?.warn(
              {
                invitationId: invitation.id,
                error: error instanceof Error ? error.message : String(error),
              },
              'stoop: the invitation email was not sent',
            );
          }
        });
      }

      return response;
    }),

  revoke: workspaceProcedure
    .meta({
      permission: 'workspace:manage_members',
      ai: {
        expose: false,
        description: 'Cancel a pending invitation. Administrative; not for agents.',
        mutation: true,
        risk: 'medium',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      const revoked = await revokeInvitation(ctx.db as never, {
        workspaceId: ctx.workspace.id,
        invitationId: input.id,
      });
      return { id: revoked.id };
    }),

  /**
   * Accept an invitation as the person who is already signed in.
   *
   * On `protectedProcedure`, because the caller is not a member yet — that is
   * the point — so there is no role to check a permission against.
   *
   * `invitations` is policed by row-level security, and an unscoped query sees
   * no rows at all, so the token alone cannot be looked up. The link therefore
   * carries the workspace id, and the scope is set to it for this transaction —
   * the same move `onboarding.createFirstWorkspace` makes. Knowing a workspace
   * id grants nothing: `acceptInvitation` still requires the token's digest to
   * match a pending, unexpired row whose email is the signed-in account's.
   */
  accept: protectedProcedure
    .meta({
      unscoped: {
        reason:
          'Runs before the caller is a member, so there is no role yet. Authorization is the invitation itself: acceptInvitation requires the token digest to match a pending, unexpired row in the named workspace, and its email to equal the email of ctx.actor.userId, which the session sets and no input can influence.',
      },
      ai: {
        expose: false,
        description: 'Accept an invitation as the signed-in account. Never for agents.',
        mutation: true,
        risk: 'medium',
      },
    })
    .input(z.object({ workspaceId: uuid, token: z.string().min(16).max(256) }))
    .mutation(async ({ ctx, input }) => {
      const [account] = await ctx.db
        .select({ email: users.email })
        .from(users)
        .where(eq(users.id, ctx.actor.userId))
        .limit(1);
      if (!account) throw errors.unauthenticated();

      await ctx.db.execute(
        sql`select set_config('stoop.workspace_id', ${input.workspaceId}, true)`,
      );

      const membership = await acceptInvitation(ctx.db as never, {
        token: input.token,
        userId: ctx.actor.userId,
        email: account.email,
      });

      return { workspaceId: membership.workspaceId, role: membership.role };
    }),
});
