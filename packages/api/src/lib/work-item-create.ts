import {
  type Transaction,
  and,
  desc,
  eq,
  isNull,
  projects,
  sql,
  states,
  workItemAssignees,
  workItemLabels,
  workItems,
} from '@sprintwire/db';
import { errors } from '@sprintwire/shared';

import type { WorkspaceContext } from '../context.js';

/**
 * Creating a work item, in one place.
 *
 * Extracted when a second caller appeared — turning a chat message into a task.
 * The alternative was a second insert somewhere else that claimed its own
 * sequence, and two ways of allocating an identifier is one way that stays
 * correct and one that quietly issues a duplicate the first time the rules
 * change.
 *
 * Takes the transaction rather than opening one. Every caller is already inside
 * the choke point's transaction, and the link rows written alongside a
 * conversion have to land or not land with the item itself.
 */
export interface NewWorkItem {
  projectId: string;
  title: string;
  description?: string | undefined;
  stateId?: string | undefined;
  priority?: 'urgent' | 'high' | 'medium' | 'low' | 'none' | undefined;
  parentId?: string | undefined;
  cycleId?: string | undefined;
  startDate?: string | undefined;
  targetDate?: string | undefined;
  assigneeIds?: string[] | undefined;
  labelIds?: string[] | undefined;
}

export interface CreatedWorkItem {
  id: string;
  sequence: number;
  identifier: string;
  projectKey: string;
  stateId: string | undefined;
}

export async function insertWorkItem(
  ctx: WorkspaceContext,
  tx: Transaction,
  input: NewWorkItem,
): Promise<CreatedWorkItem> {
  const workspaceId = ctx.workspace.id;
  const userId = ctx.actor.userId;

  // Claim the sequence atomically. A read-then-write here would let two
  // concurrent creates collide on the (project, sequence) unique index.
  //
  // `greatest(counter, highest in use) + 1` rather than `counter + 1`. The
  // counter is a cache of the highest sequence, and caches drift: a restore, an
  // import, a manual fix, or re-running the seed against a database somebody had
  // used all left it behind the data — after which every create claimed a number
  // already taken, failed on the unique index, and kept failing until somebody
  // ran SQL. Reading the real maximum makes the claim correct itself. It is one
  // index lookup on (project_id, sequence), and the row lock the UPDATE takes
  // still serializes concurrent creates on the same project.
  const claimed = await tx
    .update(projects)
    .set({
      workItemSequence: sql`greatest(
        ${projects.workItemSequence},
        (select coalesce(max(${workItems.sequence}), 0)
           from ${workItems}
          where ${workItems.projectId} = ${projects.id})
      ) + 1`,
    })
    .where(
      and(
        eq(projects.id, input.projectId),
        eq(projects.workspaceId, workspaceId),
        // A soft-deleted project must stop issuing identifiers. Without this it
        // keeps incrementing its sequence and filing new work into a project
        // nothing lists — items that exist, hold numbers, and are invisible
        // everywhere.
        isNull(projects.deletedAt),
      ),
    )
    .returning({ sequence: projects.workItemSequence, key: projects.key });

  const project = claimed[0];
  if (!project) throw errors.notFound('project');

  let stateId = input.stateId;
  if (!stateId) {
    const defaults = await tx
      .select({ id: states.id })
      .from(states)
      .where(and(eq(states.projectId, input.projectId), eq(states.isDefault, true)))
      .limit(1);
    stateId = defaults[0]?.id;
  }

  const lastRows = await tx
    .select({ sortOrder: workItems.sortOrder })
    .from(workItems)
    .where(
      and(
        eq(workItems.projectId, input.projectId),
        stateId ? eq(workItems.stateId, stateId) : isNull(workItems.stateId),
      ),
    )
    .orderBy(desc(workItems.sortOrder))
    .limit(1);

  const inserted = await tx
    .insert(workItems)
    .values({
      workspaceId,
      projectId: input.projectId,
      sequence: project.sequence,
      title: input.title,
      description: input.description,
      stateId,
      priority: input.priority ?? 'none',
      parentId: input.parentId,
      cycleId: input.cycleId,
      startDate: input.startDate,
      targetDate: input.targetDate,
      sortOrder: (lastRows[0]?.sortOrder ?? 0) + 1024,
      createdById: userId,
      updatedById: userId,
    })
    .returning({ id: workItems.id, sequence: workItems.sequence });

  const created = inserted[0];
  if (!created) throw errors.internal('work item insert returned no row');

  if (input.assigneeIds?.length) {
    await tx
      .insert(workItemAssignees)
      .values(input.assigneeIds.map((id) => ({ workspaceId, workItemId: created.id, userId: id })));
  }

  if (input.labelIds?.length) {
    await tx
      .insert(workItemLabels)
      .values(input.labelIds.map((id) => ({ workspaceId, workItemId: created.id, labelId: id })));
  }

  return {
    id: created.id,
    sequence: created.sequence,
    identifier: `${project.key}-${created.sequence}`,
    projectKey: project.key,
    stateId,
  };
}
