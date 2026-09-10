import { type SQL, and, asc, eq, isNull, or, views } from '@sprintwire/db';
import { errors } from '@sprintwire/shared';
import { z } from 'zod';

import { router, workspaceProcedure } from '../trpc.js';

/**
 * Saved views — a filter, a layout, and a name for the pair.
 *
 * Tier A parity, and the table has been in the schema since migration 0001
 * with nothing able to write a row. Without it every person rebuilds "my
 * unstarted P1s in this cycle" from the filter bar every morning, which is the
 * difference between a tool people configure once and one they operate.
 *
 * ## Mine, or the team's
 *
 * `is_shared` is the whole access model and it is deliberately not a
 * permission. A private view is visible to its owner alone; a shared one to
 * everybody who can read the project. Editing follows ownership rather than
 * role: an admin can delete a shared view (it is project furniture) but cannot
 * quietly rewrite somebody's personal one under them.
 *
 * `filters` and `display` are opaque JSON on purpose. What a filter means is
 * the client's business and it changes every time a column is added; a schema
 * here would be a second definition of the query language that goes stale the
 * first time the board grows a control.
 */

const uuid = z.string().uuid();

const layout = z.enum(['board', 'list', 'table', 'calendar', 'timeline']);

const VIEW_COLUMNS = {
  id: views.id,
  projectId: views.projectId,
  ownerId: views.ownerId,
  name: views.name,
  description: views.description,
  icon: views.icon,
  layout: views.layout,
  filters: views.filters,
  display: views.display,
  isShared: views.isShared,
  isDefault: views.isDefault,
  sortOrder: views.sortOrder,
  createdAt: views.createdAt,
} as const;

/**
 * What this caller may see: their own, plus everything shared.
 *
 * A predicate rather than two queries, and carried by every read here — the
 * same shape as `channel-access.ts`, and for the same reason. Row-level
 * security scopes to the workspace, and a private view sits inside that
 * boundary.
 */
function visibleTo(userId: string): SQL {
  const predicate = or(eq(views.isShared, true), eq(views.ownerId, userId));
  if (!predicate) throw errors.internal('view visibility predicate collapsed');
  return predicate;
}

export const viewRouter = router({
  list: workspaceProcedure
    .meta({
      permission: 'project:read',
      ai: {
        expose: true,
        description:
          'List saved views — named filter-and-layout combinations for a project. Returns the caller’s own private views plus every shared one. Use this to find how a team already looks at its work before constructing a filter from scratch.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        projectId: uuid.optional(),
        limit: z.number().int().min(1).max(200).default(100),
      }),
    )
    .query(async ({ ctx, input }) => {
      const where: SQL[] = [
        eq(views.workspaceId, ctx.workspace.id),
        isNull(views.deletedAt),
        visibleTo(ctx.actor.userId),
      ];
      if (input.projectId) where.push(eq(views.projectId, input.projectId));

      const rows = await ctx.db
        .select(VIEW_COLUMNS)
        .from(views)
        .where(and(...where))
        .orderBy(asc(views.sortOrder), asc(views.name))
        .limit(input.limit);

      return { views: rows };
    }),

  create: workspaceProcedure
    .meta({
      permission: 'project:read',
      ai: {
        expose: true,
        description:
          'Save a filter and layout as a named view. Shared views are visible to everyone who can read the project; private ones only to their owner. Prefer updating an existing view over creating a near-duplicate.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        projectId: uuid.optional(),
        name: z.string().trim().min(1).max(120),
        description: z.string().trim().max(1000).optional(),
        icon: z.string().trim().max(64).optional(),
        layout: layout.default('board'),
        /** Opaque to the server. See the note at the top of this file. */
        filters: z.record(z.string(), z.unknown()).default({}),
        display: z.record(z.string(), z.unknown()).default({}),
        isShared: z.boolean().default(false),
        sortOrder: z.number().default(0),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const [created] = await ctx.db
        .insert(views)
        .values({
          workspaceId: ctx.workspace.id,
          ...(input.projectId ? { projectId: input.projectId } : {}),
          // Always the caller. A view that could name another owner would be a
          // way to write into somebody else's private list.
          ownerId: ctx.actor.userId,
          name: input.name,
          ...(input.description ? { description: input.description } : {}),
          ...(input.icon ? { icon: input.icon } : {}),
          layout: input.layout,
          filters: input.filters,
          display: input.display,
          isShared: input.isShared,
          sortOrder: input.sortOrder,
        })
        .returning(VIEW_COLUMNS);

      if (!created) throw errors.internal('the view insert returned no row');
      return created;
    }),

  update: workspaceProcedure
    .meta({
      permission: 'project:read',
      ai: {
        expose: true,
        description:
          'Change a saved view’s name, filters, layout or sharing. Only the view’s owner can change it — a shared view is still somebody’s, and rewriting one under them is not a moderation action.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        name: z.string().trim().min(1).max(120).optional(),
        description: z.string().trim().max(1000).nullable().optional(),
        icon: z.string().trim().max(64).nullable().optional(),
        layout: layout.optional(),
        filters: z.record(z.string(), z.unknown()).optional(),
        display: z.record(z.string(), z.unknown()).optional(),
        isShared: z.boolean().optional(),
        sortOrder: z.number().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { id, workspaceId: _scope, ...changes } = input;
      const set = Object.fromEntries(
        Object.entries(changes).filter(([, value]) => value !== undefined),
      );
      if (Object.keys(set).length === 0) throw errors.invalid('Name something to change.');

      const [updated] = await ctx.db
        .update(views)
        .set(set)
        .where(
          and(
            eq(views.id, id),
            eq(views.workspaceId, ctx.workspace.id),
            // Ownership, not role. Editing follows who made it.
            eq(views.ownerId, ctx.actor.userId),
            isNull(views.deletedAt),
          ),
        )
        .returning(VIEW_COLUMNS);

      // NOT_FOUND for a view owned by somebody else, not FORBIDDEN — the same
      // rule the rest of the product follows, so an id cannot be used to
      // discover whose private views exist.
      if (!updated) throw errors.notFound('view');
      return updated;
    }),

  remove: workspaceProcedure
    .meta({
      permission: 'project:read',
      ai: {
        expose: true,
        description:
          'Delete a saved view. The owner can delete their own; a shared view can also be deleted by a project admin, because it is project furniture rather than a personal setting.',
        mutation: true,
        risk: 'medium',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      const admin = ctx.role === 'admin' || ctx.role === 'owner';

      const where: SQL[] = [
        eq(views.id, input.id),
        eq(views.workspaceId, ctx.workspace.id),
        isNull(views.deletedAt),
      ];

      // An admin may clear away a *shared* view. A private one stays private:
      // being an admin is not a reason to reach into somebody's own list.
      if (!admin) where.push(eq(views.ownerId, ctx.actor.userId));
      else {
        const reach = or(eq(views.ownerId, ctx.actor.userId), eq(views.isShared, true));
        if (!reach) throw errors.internal('view removal predicate collapsed');
        where.push(reach);
      }

      const [removed] = await ctx.db
        .update(views)
        .set({ deletedAt: new Date() })
        .where(and(...where))
        .returning({ id: views.id });

      if (!removed) throw errors.notFound('view');
      return removed;
    }),
});
