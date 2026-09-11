import {
  type SQL,
  activityLog,
  and,
  count,
  desc,
  eq,
  isNull,
  notifications,
  users,
} from '@sprintwire/db';
import { errors } from '@sprintwire/shared';
import { z } from 'zod';
import { router, workspaceProcedure } from '../trpc.js';

/**
 * The unified inbox, and the activity feed behind it.
 *
 * One table across every kind of notification — a chat mention, an assignment,
 * a review request — because the inbox is a read of that table ordered by time,
 * not a merge of three sources at query time. A merge would need every source to
 * agree on paging and ordering, and would grow a new special case for each
 * source added. See the note on `notifications` in the schema.
 *
 * ## Every read is filtered by the caller, not just by the workspace
 *
 * Row-level security scopes these to one workspace, and a workspace is a team.
 * The policy is therefore not enough on its own: a colleague is inside the same
 * scope, and their inbox is not yours to read. Every query here carries
 * `user_id = ctx.actor.userId` as well, and there is no procedure that takes a
 * user id as an argument — there is no shape of call that could return someone
 * else's notifications.
 */

const uuid = z.string().uuid();

export const inboxRouter = router({
  list: workspaceProcedure
    .meta({
      // A person may always read their own inbox; membership is the only
      // question, and `workspaceProcedure` has already answered it.
      permission: 'workspace:read',
      ai: {
        expose: true,
        description:
          'List the caller’s own notifications, newest first — mentions, assignments and review requests in one feed. Use this to answer "what needs my attention". It only ever returns the caller’s own.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        /** Unread only. The default is everything, which is what an inbox shows. */
        unreadOnly: z.boolean().default(false),
        includeArchived: z.boolean().default(false),
        limit: z.number().int().min(1).max(100).default(50),
      }),
    )
    .query(async ({ ctx, input }) => {
      const where: SQL[] = [
        eq(notifications.workspaceId, ctx.workspace.id),
        eq(notifications.userId, ctx.actor.userId),
      ];

      if (input.unreadOnly) where.push(isNull(notifications.readAt));
      if (!input.includeArchived) where.push(isNull(notifications.archivedAt));

      const rows = await ctx.db
        .select({
          id: notifications.id,
          type: notifications.type,
          entityType: notifications.entityType,
          entityId: notifications.entityId,
          title: notifications.title,
          body: notifications.body,
          url: notifications.url,
          metadata: notifications.metadata,
          actorId: notifications.actorId,
          actorType: notifications.actorType,
          // Who did it, so a row can say "Ada reacted" with a face rather than
          // a bare "Reacted to your message".
          actorName: users.name,
          actorImage: users.image,
          readAt: notifications.readAt,
          createdAt: notifications.createdAt,
        })
        .from(notifications)
        .leftJoin(users, eq(users.id, notifications.actorId))
        .where(and(...where))
        .orderBy(desc(notifications.createdAt))
        .limit(input.limit);

      return { notifications: rows };
    }),

  unreadCount: workspaceProcedure
    .meta({
      permission: 'workspace:read',
      ai: {
        expose: true,
        description: 'How many unread notifications the caller has in this workspace.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional() }))
    .query(async ({ ctx }) => {
      // The partial index `notifications_user_unread_idx` covers exactly this
      // predicate. A badge is rendered on every page, so it is worth the index
      // existing and worth this query matching it.
      const [row] = await ctx.db
        .select({ unread: count() })
        .from(notifications)
        .where(
          and(
            eq(notifications.workspaceId, ctx.workspace.id),
            eq(notifications.userId, ctx.actor.userId),
            isNull(notifications.readAt),
            isNull(notifications.archivedAt),
          ),
        );

      return { unread: row?.unread ?? 0 };
    }),

  markRead: workspaceProcedure
    .meta({
      permission: 'workspace:read',
      ai: {
        expose: true,
        description:
          'Mark one notification read. Use this after acting on something, so it stops asking for attention.',
        mutation: true,
        risk: 'low',
        autoApprove: {
          reason:
            'Marking one of your own notifications read changes nothing anyone else can see and is trivially undone.',
        },
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      const [updated] = await ctx.db
        .update(notifications)
        .set({ readAt: new Date() })
        .where(
          and(
            eq(notifications.id, input.id),
            eq(notifications.workspaceId, ctx.workspace.id),
            // Without this, one member could mark another's notifications read.
            // The policy would not stop it: they are in the same workspace.
            eq(notifications.userId, ctx.actor.userId),
          ),
        )
        .returning({ id: notifications.id });

      if (!updated) throw errors.notFound('notification');
      return updated;
    }),

  markAllRead: workspaceProcedure
    .meta({
      permission: 'workspace:read',
      ai: {
        expose: true,
        description:
          'Mark every unread notification in this workspace read. Prefer markRead unless the caller asked to clear the whole inbox.',
        mutation: true,
        risk: 'medium',
      },
    })
    .input(z.object({ workspaceId: uuid.optional() }))
    .mutation(async ({ ctx }) => {
      const cleared = await ctx.db
        .update(notifications)
        .set({ readAt: new Date() })
        .where(
          and(
            eq(notifications.workspaceId, ctx.workspace.id),
            eq(notifications.userId, ctx.actor.userId),
            isNull(notifications.readAt),
          ),
        )
        .returning({ id: notifications.id });

      return { cleared: cleared.length };
    }),

  /**
   * What has happened to one thing.
   *
   * Read by entity rather than by workspace, because that is what a history
   * panel is: `activity_log_entity_created_idx` exists for this query and no
   * other. A workspace-wide feed is a different question with a different index,
   * and worth adding when there is a surface that asks it.
   */
  activity: workspaceProcedure
    .meta({
      permission: 'workspace:read',
      ai: {
        expose: true,
        description:
          'The change history of one work item, document or project — who changed what, and when. Use this to answer "what happened to this" rather than guessing from its current state.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        entityType: z.enum([
          'work_item',
          'document',
          'project',
          'cycle',
          'module',
          'workspace',
          'member',
        ]),
        entityId: uuid,
        limit: z.number().int().min(1).max(200).default(50),
      }),
    )
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db
        .select({
          id: activityLog.id,
          action: activityLog.action,
          field: activityLog.field,
          oldValue: activityLog.oldValue,
          newValue: activityLog.newValue,
          metadata: activityLog.metadata,
          actorId: activityLog.actorId,
          actorType: activityLog.actorType,
          createdAt: activityLog.createdAt,
        })
        .from(activityLog)
        .where(
          and(
            eq(activityLog.workspaceId, ctx.workspace.id),
            eq(activityLog.entityType, input.entityType),
            eq(activityLog.entityId, input.entityId),
          ),
        )
        .orderBy(desc(activityLog.createdAt))
        .limit(input.limit);

      return { activity: rows };
    }),
});
