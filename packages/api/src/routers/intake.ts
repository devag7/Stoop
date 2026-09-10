import { type SQL, and, asc, desc, eq, intakeItems, isNull } from '@sprintwire/db';
import { errors } from '@sprintwire/shared';
import { z } from 'zod';

import { insertWorkItem } from '../lib/work-item-create.js';
import { router, workspaceProcedure } from '../trpc.js';

/**
 * Intake and triage — requests that are not work yet.
 *
 * Tier A parity. `intake_items` has been in the schema since migration 0001,
 * with a status enum covering the whole triage lifecycle and no procedure that
 * could move a row through it.
 *
 * ## Why this is not just a work item with a status
 *
 * A backlog is what a team has agreed to do. Intake is what has been *asked*
 * of them, which is a different list with a different audience — a client, a
 * form, an email — and mixing the two means the backlog's size stops meaning
 * anything. An intake item becomes a work item at exactly one moment, when
 * somebody accepts it, and the row keeps a pointer to what it became.
 *
 * ## Accepting creates the item here, not by a second call
 *
 * `accept` inserts the work item through `insertWorkItem`, the same helper
 * `workItem.create` and message-conversion use, in the same transaction as the
 * status change. Two round trips would leave an accepted intake item pointing
 * at nothing whenever the second one failed.
 */

const uuid = z.string().uuid();

const INTAKE_COLUMNS = {
  id: intakeItems.id,
  projectId: intakeItems.projectId,
  title: intakeItems.title,
  description: intakeItems.description,
  status: intakeItems.status,
  source: intakeItems.source,
  workItemId: intakeItems.workItemId,
  duplicateOfWorkItemId: intakeItems.duplicateOfWorkItemId,
  submittedByUserId: intakeItems.submittedByUserId,
  submitterName: intakeItems.submitterName,
  submitterEmail: intakeItems.submitterEmail,
  triagedById: intakeItems.triagedById,
  triagedAt: intakeItems.triagedAt,
  declineReason: intakeItems.declineReason,
  snoozedUntil: intakeItems.snoozedUntil,
  createdAt: intakeItems.createdAt,
} as const;

/** Reads one row, or refuses. Every mutation starts here. */
async function readItem(
  ctx: Parameters<typeof insertWorkItem>[0],
  id: string,
): Promise<{ id: string; projectId: string; title: string; description: string | null }> {
  const [row] = await ctx.db
    .select({
      id: intakeItems.id,
      projectId: intakeItems.projectId,
      title: intakeItems.title,
      description: intakeItems.description,
    })
    .from(intakeItems)
    .where(
      and(
        eq(intakeItems.id, id),
        eq(intakeItems.workspaceId, ctx.workspace.id),
        isNull(intakeItems.deletedAt),
      ),
    )
    .limit(1);

  if (!row) throw errors.notFound('intake item');
  return row;
}

export const intakeRouter = router({
  list: workspaceProcedure
    .meta({
      permission: 'work_item:read',
      ai: {
        expose: true,
        description:
          'List intake items — requests that have not been triaged into work yet. Filter by status to find what is waiting on a decision. This is not the backlog: an intake item becomes a work item only when somebody accepts it.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        projectId: uuid.optional(),
        status: z.enum(['pending', 'accepted', 'declined', 'duplicate', 'snoozed']).optional(),
        limit: z.number().int().min(1).max(200).default(50),
      }),
    )
    .query(async ({ ctx, input }) => {
      const where: SQL[] = [
        eq(intakeItems.workspaceId, ctx.workspace.id),
        isNull(intakeItems.deletedAt),
      ];
      if (input.projectId) where.push(eq(intakeItems.projectId, input.projectId));
      if (input.status) where.push(eq(intakeItems.status, input.status));

      const items = await ctx.db
        .select(INTAKE_COLUMNS)
        .from(intakeItems)
        // Oldest first for pending — a triage queue is a queue, and the thing
        // waiting longest is the thing to look at. Everything else newest
        // first, because those are being reviewed rather than worked through.
        .orderBy(
          input.status === 'pending' ? asc(intakeItems.createdAt) : desc(intakeItems.createdAt),
        )
        .where(and(...where))
        .limit(input.limit);

      return { items };
    }),

  create: workspaceProcedure
    .meta({
      permission: 'work_item:create',
      ai: {
        expose: true,
        description:
          'File a request into a project’s intake queue. Use this rather than creating a work item when the request has not been agreed to yet — the backlog is what a team has committed to, and intake is what has been asked of them.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        projectId: uuid,
        title: z.string().trim().min(1).max(500),
        description: z.string().trim().max(20_000).optional(),
        submitterName: z.string().trim().max(200).optional(),
        submitterEmail: z.string().trim().email().max(320).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const [created] = await ctx.db
        .insert(intakeItems)
        .values({
          workspaceId: ctx.workspace.id,
          projectId: input.projectId,
          title: input.title,
          ...(input.description ? { description: input.description } : {}),
          status: 'pending',
          source: 'manual',
          // Who filed it. A form submission would set the submitter columns
          // instead and leave this null, which is how an external request is
          // told apart from a colleague's.
          submittedByUserId: ctx.actor.userId,
          ...(input.submitterName ? { submitterName: input.submitterName } : {}),
          ...(input.submitterEmail ? { submitterEmail: input.submitterEmail } : {}),
        })
        .returning(INTAKE_COLUMNS);

      if (!created) throw errors.internal('the intake insert returned no row');
      return created;
    }),

  /**
   * Turn a request into work.
   *
   * The one moment an intake item becomes a work item. Both writes are in the
   * choke point's transaction, so an accepted row can never point at an item
   * that was not created.
   */
  accept: workspaceProcedure
    .meta({
      permission: 'intake:triage',
      ai: {
        expose: true,
        description:
          'Accept an intake request and create the work item for it, in one step. The intake row keeps a pointer to what it became, so the trail from request to work survives.',
        mutation: true,
        risk: 'medium',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        /** Defaults to the project the request was filed against. */
        projectId: uuid.optional(),
        title: z.string().trim().min(1).max(500).optional(),
        priority: z.enum(['urgent', 'high', 'medium', 'low', 'none']).optional(),
        assigneeIds: z.array(uuid).max(20).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const request = await readItem(ctx, input.id);

      const item = await insertWorkItem(ctx, ctx.db as never, {
        projectId: input.projectId ?? request.projectId,
        title: input.title ?? request.title,
        ...(request.description ? { description: request.description } : {}),
        ...(input.priority ? { priority: input.priority } : {}),
        ...(input.assigneeIds ? { assigneeIds: input.assigneeIds } : {}),
      });

      const [accepted] = await ctx.db
        .update(intakeItems)
        .set({
          status: 'accepted',
          workItemId: item.id,
          triagedById: ctx.actor.userId,
          triagedAt: new Date(),
        })
        .where(and(eq(intakeItems.id, input.id), eq(intakeItems.workspaceId, ctx.workspace.id)))
        .returning(INTAKE_COLUMNS);

      if (!accepted) throw errors.notFound('intake item');
      return { intake: accepted, workItem: item };
    }),

  /**
   * Decline, mark as a duplicate, or put it down until a date.
   *
   * One procedure rather than three, because they are the same act — a person
   * deciding this is not work now — and the only difference is what the row
   * records about why.
   */
  triage: workspaceProcedure
    .meta({
      permission: 'intake:triage',
      ai: {
        expose: true,
        description:
          'Decline an intake request, mark it as a duplicate of an existing item, or snooze it until a date. Declining asks for a reason, which is what the requester is told.',
        mutation: true,
        risk: 'medium',
      },
    })
    .input(
      z
        .object({
          workspaceId: uuid.optional(),
          id: uuid,
          status: z.enum(['declined', 'duplicate', 'snoozed', 'pending']),
          declineReason: z.string().trim().max(2000).optional(),
          duplicateOfWorkItemId: uuid.optional(),
          snoozedUntil: z.coerce.date().optional(),
        })
        .refine(
          (value) => value.status !== 'duplicate' || Boolean(value.duplicateOfWorkItemId),
          'say which item this duplicates',
        )
        .refine(
          (value) => value.status !== 'snoozed' || Boolean(value.snoozedUntil),
          'say when to look at this again',
        ),
    )
    .mutation(async ({ ctx, input }) => {
      await readItem(ctx, input.id);

      const [triaged] = await ctx.db
        .update(intakeItems)
        .set({
          status: input.status,
          triagedById: ctx.actor.userId,
          triagedAt: new Date(),
          // Cleared on the way through, so a row that was snoozed and is now
          // declined does not keep a date that no longer means anything.
          declineReason: input.status === 'declined' ? (input.declineReason ?? null) : null,
          duplicateOfWorkItemId:
            input.status === 'duplicate' ? (input.duplicateOfWorkItemId ?? null) : null,
          snoozedUntil: input.status === 'snoozed' ? (input.snoozedUntil ?? null) : null,
        })
        .where(and(eq(intakeItems.id, input.id), eq(intakeItems.workspaceId, ctx.workspace.id)))
        .returning(INTAKE_COLUMNS);

      if (!triaged) throw errors.notFound('intake item');
      return triaged;
    }),
});
