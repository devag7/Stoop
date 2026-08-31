import { type SQL, and, asc, desc, eq, isNull, labels, projects } from '@sprintwire/db';
import { errors } from '@sprintwire/shared';
import { z } from 'zod';
import { append } from '../lib/ordering.js';
import { router, workspaceProcedure } from '../trpc.js';

/**
 * Labels — free-form tags on work items.
 *
 * A label is either project-scoped or workspace-wide, and `project_id IS NULL`
 * is what distinguishes them. That makes `labels_project_name_uq` useless for
 * the workspace-wide case — Postgres treats NULLs as distinct, so the index
 * happily accepts two workspace labels called "bug" — so uniqueness is checked
 * here instead of being left to the database.
 *
 * `labels` has no `deleted_at`: a label carries no history worth preserving and
 * `work_item_labels` cascades, so `delete` is a real delete. That is the one
 * place in this package where it is.
 */

const uuid = z.string().uuid();
const hexColor = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Use a six-digit hex colour, e.g. #6b7280.');

export const labelRouter = router({
  list: workspaceProcedure
    .meta({
      permission: 'project:read',
      ai: {
        expose: true,
        description:
          'List labels. Omit projectId for every label the workspace has; pass a projectId for that project’s labels plus the workspace-wide ones. Use this to resolve label names into the ids that workItem.setLabels needs.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        /** A project's own labels plus the workspace-wide ones. */
        projectId: uuid.optional(),
        /** Restrict to workspace-wide labels only. */
        workspaceOnly: z.boolean().default(false),
        limit: z.number().int().min(1).max(500).default(200),
      }),
    )
    .query(async ({ ctx, input }) => {
      const where: SQL[] = [eq(labels.workspaceId, ctx.workspace.id)];
      if (input.workspaceOnly) where.push(isNull(labels.projectId));

      const rows = await ctx.db
        .select({
          id: labels.id,
          projectId: labels.projectId,
          name: labels.name,
          description: labels.description,
          color: labels.color,
          sortOrder: labels.sortOrder,
        })
        .from(labels)
        .where(and(...where))
        .orderBy(asc(labels.sortOrder), asc(labels.name))
        .limit(input.limit);

      // Scoping is applied here rather than as an OR in the predicate: the
      // workspace index already narrows to a handful of rows, and keeping the
      // WHERE clause a flat AND list is what lets Postgres use it.
      const selected = input.projectId
        ? rows.filter((l) => l.projectId === null || l.projectId === input.projectId)
        : rows;

      return { labels: selected };
    }),

  create: workspaceProcedure
    .meta({
      permission: 'project:update',
      ai: {
        expose: true,
        description:
          'Create a label. Omit projectId to make it available across the whole workspace. Check label.list first — reusing an existing label is almost always what the user means.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        projectId: uuid.optional(),
        name: z.string().trim().min(1).max(120),
        description: z.string().max(2000).optional(),
        color: hexColor.default('#6b7280'),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      return ctx.db.transaction(async (tx) => {
        if (input.projectId) {
          const projectRows = await tx
            .select({ id: projects.id })
            .from(projects)
            .where(
              and(
                eq(projects.id, input.projectId),
                eq(projects.workspaceId, workspaceId),
                isNull(projects.deletedAt),
              ),
            )
            .limit(1);

          if (!projectRows[0]) throw errors.notFound('project');
        }

        const scope: SQL[] = [
          eq(labels.workspaceId, workspaceId),
          eq(labels.name, input.name),
          input.projectId ? eq(labels.projectId, input.projectId) : isNull(labels.projectId),
        ];

        const clash = await tx
          .select({ id: labels.id })
          .from(labels)
          .where(and(...scope))
          .limit(1);

        if (clash[0]) {
          throw errors.conflict(
            `A label called "${input.name}" already exists in this ${input.projectId ? 'project' : 'workspace'}.`,
            { name: input.name, labelId: clash[0].id },
          );
        }

        const lastRows = await tx
          .select({ sortOrder: labels.sortOrder })
          .from(labels)
          .where(eq(labels.workspaceId, workspaceId))
          .orderBy(desc(labels.sortOrder))
          .limit(1);

        const inserted = await tx
          .insert(labels)
          .values({
            workspaceId,
            projectId: input.projectId,
            name: input.name,
            description: input.description,
            color: input.color,
            sortOrder: append(lastRows[0]?.sortOrder ?? null),
          })
          .returning({ id: labels.id, name: labels.name });

        const created = inserted[0];
        if (!created) throw errors.internal('label insert returned no row');
        return created;
      });
    }),

  update: workspaceProcedure
    .meta({
      permission: 'project:update',
      ai: {
        expose: true,
        description:
          'Rename a label or change its colour. Prefer this over delete-then-create: renaming keeps the label attached to every work item that already carries it.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        name: z.string().trim().min(1).max(120).optional(),
        description: z.string().max(2000).nullable().optional(),
        color: hexColor.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const updated = await ctx.db
        .update(labels)
        .set({
          name: input.name,
          description: input.description,
          color: input.color,
          updatedAt: new Date(),
        })
        .where(and(eq(labels.id, input.id), eq(labels.workspaceId, ctx.workspace.id)))
        .returning({ id: labels.id });

      if (!updated[0]) throw errors.notFound('label');
      return { id: updated[0].id };
    }),

  delete: workspaceProcedure
    .meta({
      permission: 'project:update',
      ai: {
        expose: true,
        description:
          'Delete a label and remove it from every work item that carries it. Irreversible — rename it instead if the user only wants it to read differently.',
        mutation: true,
        risk: 'destructive',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      // `work_item_labels` cascades from here, which is the intended behaviour:
      // dropping a tag should un-tag, not block.
      const deleted = await ctx.db
        .delete(labels)
        .where(and(eq(labels.id, input.id), eq(labels.workspaceId, ctx.workspace.id)))
        .returning({ id: labels.id });

      if (!deleted[0]) throw errors.notFound('label');
      return { id: deleted[0].id };
    }),
});
