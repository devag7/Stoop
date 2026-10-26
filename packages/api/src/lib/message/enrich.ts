import {
  and,
  asc,
  attachments,
  eq,
  inArray,
  isNull,
  projects,
  reactions,
  states,
  workItemMessageLinks,
  workItems,
} from '@sprintwire/db';
import { LIMITS } from '@sprintwire/shared';
import type { WorkspaceContext } from '../../context.js';

/** The first line of a message, for a work item title made out of it. */
export function firstLine(body: string): string {
  const line = body.split('\n', 1)[0]?.trim() ?? '';
  return line.length > LIMITS.workItemTitle ? `${line.slice(0, LIMITS.workItemTitle - 1)}…` : line;
}

/**
 * The work items these messages point at.
 *
 * Fetched alongside the page of messages rather than per message: a chip on
 * every line would otherwise be one query per line, which is the shape that
 * looks fine in a channel with four messages and falls over in one with four
 * hundred.
 *
 * The state is read live rather than stored on the link, which is the whole
 * point of a chip — a mention written last week shows what the item is now, not
 * what it was when someone typed it.
 */
export async function linksForMessages(ctx: WorkspaceContext, messageIds: string[]) {
  if (messageIds.length === 0) return [];

  return ctx.db
    .select({
      messageId: workItemMessageLinks.messageId,
      linkType: workItemMessageLinks.linkType,
      workItemId: workItems.id,
      title: workItems.title,
      sequence: workItems.sequence,
      projectKey: projects.key,
      stateName: states.name,
      stateGroup: states.group,
    })
    .from(workItemMessageLinks)
    .innerJoin(workItems, eq(workItems.id, workItemMessageLinks.workItemId))
    .innerJoin(projects, eq(projects.id, workItems.projectId))
    .leftJoin(states, eq(states.id, workItems.stateId))
    .where(
      and(
        eq(workItemMessageLinks.workspaceId, ctx.workspace.id),
        inArray(workItemMessageLinks.messageId, messageIds),
        isNull(workItems.deletedAt),
      ),
    );
}

/**
 * Reactions on a page of messages.
 *
 * One query for the page rather than one per message, for the same reason the
 * chips are: a row of counts under every line is otherwise a query per line,
 * which is fine in a channel with four messages and falls over in one with four
 * hundred.
 */
export async function reactionsForMessages(ctx: WorkspaceContext, messageIds: string[]) {
  if (messageIds.length === 0) return [];

  return ctx.db
    .select({
      messageId: reactions.messageId,
      emoji: reactions.emoji,
      userId: reactions.userId,
    })
    .from(reactions)
    .where(
      and(eq(reactions.workspaceId, ctx.workspace.id), inArray(reactions.messageId, messageIds)),
    )
    .orderBy(asc(reactions.createdAt));
}

/**
 * Files on a page of messages.
 *
 * Metadata only — no signed URLs. Signing every attachment on every timeline
 * read would be one signature per file per poll, and most are never clicked;
 * `attachment.list` signs on demand for the one somebody actually opens.
 */
export async function attachmentsForMessages(ctx: WorkspaceContext, messageIds: string[]) {
  if (messageIds.length === 0) return [];

  return ctx.db
    .select({
      id: attachments.id,
      messageId: attachments.entityId,
      fileName: attachments.fileName,
      mimeType: attachments.mimeType,
      sizeBytes: attachments.sizeBytes,
      // Who posted it, so the interface can offer rename and remove to the one
      // person entitled to them rather than to everybody.
      uploadedById: attachments.uploadedById,
    })
    .from(attachments)
    .where(
      and(
        eq(attachments.workspaceId, ctx.workspace.id),
        eq(attachments.entityType, 'message'),
        inArray(attachments.entityId, messageIds),
        isNull(attachments.deletedAt),
      ),
    );
}
