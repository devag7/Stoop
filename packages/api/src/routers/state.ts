import {
  type SQL,
  type Transaction,
  and,
  asc,
  count,
  desc,
  eq,
  isNull,
  projects,
  states,
  workItems,
} from '@sprintwire/db';
import { errors } from '@sprintwire/shared';
import { z } from 'zod';
import { append, positionForIndex, rebalance } from '../lib/ordering.js';
import { router, workspaceProcedure } from '../trpc.js';

/**
 * Workflow states — the columns of a board.
 *
 * `position` is fractional and scoped to a `group`, so a column drag writes one
 * row rather than renumbering the board. `delete` refuses to run while work
 * items still reference the state: the FK is `ON DELETE RESTRICT`, so the
 * alternative to this check is not a cascade but a raw constraint violation with
 * a message nobody can act on. Orphaning the items instead would be worse — a
 * work item with no state does not appear on any board.
 */

const uuid = z.string().uuid();
const stateGroup = z.enum(['backlog', 'unstarted', 'started', 'completed', 'cancelled']);
const hexColor = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Use a six-digit hex colour, e.g. #6b7280.');

export const stateRouter = router({
  list: workspaceProcedure
    .meta({
      permission: 'project:read',
      ai: {
        expose: true,
        description:
          'List a project’s workflow states in board order. Call this to turn a state name the user said ("in progress") into the state id that work item create and move require.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        projectId: uuid,
        groups: z.array(stateGroup).max(5).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const where: SQL[] = [
        eq(states.workspaceId, ctx.workspace.id),
        eq(states.projectId, input.projectId),
      ];

      if (input.groups?.length === 1 && input.groups[0]) {
        where.push(eq(states.group, input.groups[0]));
      }

      const rows = await ctx.db
        .select({
          id: states.id,
          projectId: states.projectId,
          name: states.name,
          description: states.description,
          color: states.color,
          group: states.group,
          position: states.position,
          isDefault: states.isDefault,
        })
        .from(states)
        .where(and(...where))
        .orderBy(asc(states.position), asc(states.id));

      const selected = input.groups?.length
        ? rows.filter((s) => input.groups?.includes(s.group))
        : rows;

      return { states: selected };
    }),

  create: workspaceProcedure
    .meta({
      permission: 'project:manage_settings',
      ai: {
        expose: true,
        description:
          'Add a workflow state to a project. Every state belongs to one of the five groups, which is what tells the board, burndown and "is it done?" how to treat it.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        projectId: uuid,
        name: z.string().trim().min(1).max(120),
        group: stateGroup,
        description: z.string().max(2000).optional(),
        color: hexColor.default('#6b7280'),
        isDefault: z.boolean().default(false),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      return ctx.db.transaction(async (tx) => {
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

        const clash = await tx
          .select({ id: states.id })
          .from(states)
          .where(and(eq(states.projectId, input.projectId), eq(states.name, input.name)))
          .limit(1);

        if (clash[0]) {
          throw errors.conflict(`This project already has a state called "${input.name}".`, {
            name: input.name,
          });
        }

        const lastRows = await tx
          .select({ position: states.position })
          .from(states)
          .where(and(eq(states.projectId, input.projectId), eq(states.group, input.group)))
          .orderBy(desc(states.position))
          .limit(1);

        if (input.isDefault) await clearDefault(tx, input.projectId);

        const inserted = await tx
          .insert(states)
          .values({
            workspaceId,
            projectId: input.projectId,
            name: input.name,
            description: input.description,
            color: input.color,
            group: input.group,
            position: append(lastRows[0]?.position ?? null),
            isDefault: input.isDefault,
          })
          .returning({ id: states.id, name: states.name, position: states.position });

        const created = inserted[0];
        if (!created) throw errors.internal('state insert returned no row');
        return created;
      });
    }),

  update: workspaceProcedure
    .meta({
      permission: 'project:manage_settings',
      ai: {
        expose: true,
        description:
          'Rename a workflow state or change its colour, group or default flag. Prefer this over deleting and recreating, which would strand every work item currently in the state.',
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
        group: stateGroup.optional(),
        isDefault: z.literal(true).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      return ctx.db.transaction(async (tx) => {
        const found = await tx
          .select({ id: states.id, projectId: states.projectId })
          .from(states)
          .where(and(eq(states.id, input.id), eq(states.workspaceId, workspaceId)))
          .limit(1);

        const state = found[0];
        if (!state) throw errors.notFound('state');

        // Exactly one default per project. Un-setting is expressed by making a
        // different state the default, never by clearing this one — a project
        // with no default cannot place a newly created work item.
        if (input.isDefault) await clearDefault(tx, state.projectId);

        const updated = await tx
          .update(states)
          .set({
            name: input.name,
            description: input.description,
            color: input.color,
            group: input.group,
            isDefault: input.isDefault,
            updatedAt: new Date(),
          })
          .where(and(eq(states.id, input.id), eq(states.workspaceId, workspaceId)))
          .returning({ id: states.id });

        if (!updated[0]) throw errors.notFound('state');
        return { id: updated[0].id };
      });
    }),

  reorder: workspaceProcedure
    .meta({
      permission: 'project:manage_settings',
      ai: {
        expose: true,
        description:
          'Move a workflow state to a new slot on the board, optionally into a different group. This is what dragging a board column does; it does not move any work items.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        /** Destination slot within the group. Clamped server-side. */
        index: z.number().int().min(0),
        /** Supply to move the state into a different group at the same time. */
        group: stateGroup.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      return ctx.db.transaction(async (tx) => {
        const found = await tx
          .select({ id: states.id, projectId: states.projectId, group: states.group })
          .from(states)
          .where(and(eq(states.id, input.id), eq(states.workspaceId, workspaceId)))
          .limit(1);

        const state = found[0];
        if (!state) throw errors.notFound('state');

        const group = input.group ?? state.group;

        const siblings = await tx
          .select({ id: states.id, sortOrder: states.position })
          .from(states)
          .where(and(eq(states.projectId, state.projectId), eq(states.group, group)))
          .orderBy(asc(states.position), asc(states.id));

        const others = siblings.filter((s) => s.id !== input.id);
        const { sortOrder: position, shouldRebalance } = positionForIndex(others, input.index);

        await tx
          .update(states)
          .set({ position, group, updatedAt: new Date() })
          .where(eq(states.id, input.id));

        // The gap between neighbours ran out. The move above still landed
        // correctly; spread the group so the next drag has room.
        let finalPosition = position;

        if (shouldRebalance) {
          const ordered = [...others];
          ordered.splice(Math.min(input.index, ordered.length), 0, {
            id: input.id,
            sortOrder: position,
          });
          const spread = rebalance(ordered.length);

          for (let i = 0; i < ordered.length; i++) {
            const row = ordered[i];
            const next = spread[i];
            if (!row || next === undefined) continue;
            await tx.update(states).set({ position: next }).where(eq(states.id, row.id));
            // Report what was written, not the pre-spread midpoint. A client
            // reordering optimistically from the returned value would otherwise
            // put the column in the wrong place until its next fetch.
            if (row.id === input.id) finalPosition = next;
          }
        }

        return { id: input.id, group, position: finalPosition, rebalanced: shouldRebalance };
      });
    }),

  delete: workspaceProcedure
    .meta({
      permission: 'project:manage_settings',
      ai: {
        expose: true,
        description:
          'Delete a workflow state. Fails while any work item is still in it — move those items to another state first. Never available for the project’s default state.',
        mutation: true,
        risk: 'destructive',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      return ctx.db.transaction(async (tx) => {
        const found = await tx
          .select({ id: states.id, name: states.name, isDefault: states.isDefault })
          .from(states)
          .where(and(eq(states.id, input.id), eq(states.workspaceId, workspaceId)))
          .limit(1);

        const state = found[0];
        if (!state) throw errors.notFound('state');

        if (state.isDefault) {
          throw errors.conflict(
            `"${state.name}" is this project's default state, so new work items would have nowhere to go. Make another state the default first.`,
            { reason: 'default_state', stateId: state.id },
          );
        }

        const counted = await tx
          .select({ items: count() })
          .from(workItems)
          .where(
            and(
              eq(workItems.stateId, input.id),
              eq(workItems.workspaceId, workspaceId),
              isNull(workItems.deletedAt),
            ),
          );

        const remaining = counted[0]?.items ?? 0;
        if (remaining > 0) {
          throw errors.conflict(
            `"${state.name}" still has ${remaining} work ${remaining === 1 ? 'item' : 'items'} in it. Move them to another state first, then delete this one.`,
            { reason: 'state_not_empty', stateId: state.id, workItemCount: remaining },
          );
        }

        await tx
          .delete(states)
          .where(and(eq(states.id, input.id), eq(states.workspaceId, workspaceId)));

        return { id: input.id };
      });
    }),
});

/**
 * Clear the current default for a project so a new one can take its place.
 *
 * Called inside the transaction that sets the new default, which is what keeps
 * "exactly one default per project" true for any concurrent reader.
 */
async function clearDefault(tx: Transaction, projectId: string): Promise<void> {
  await tx
    .update(states)
    .set({ isDefault: false, updatedAt: new Date() })
    .where(and(eq(states.projectId, projectId), eq(states.isDefault, true)));
}
