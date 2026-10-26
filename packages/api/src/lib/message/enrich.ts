import { and, asc, attachments, eq, inArray, isNull, reactions } from '@sprintwire/db';
import type { WorkspaceContext } from '../../context.js';

/**
 * Reactions on a page of messages.
 *
 * One query for the page rather than one per message: a row of counts under
 * every line is otherwise a query per line,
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
