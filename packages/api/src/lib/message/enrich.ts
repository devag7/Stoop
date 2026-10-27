import {
  and,
  asc,
  attachments,
  eq,
  inArray,
  isNull,
  max,
  messages,
  reactions,
  threads,
} from '@stoop/db';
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

/** How many repliers a thread summary shows as avatars. */
const SUMMARY_PEOPLE = 3;

/**
 * Who replied to each root message, and when the last reply was.
 *
 * What a thread summary under a message needs: "Ada, Grace · Last reply 2h
 * ago". One grouped query for the page, keyed by the root message, and only for
 * the messages that have replies at all. The people come most-recent first, so
 * the avatars show who is in the conversation now rather than who opened it.
 */
export async function threadSummariesForMessages(
  ctx: WorkspaceContext,
  rootMessageIds: string[],
): Promise<{ rootMessageId: string; participantIds: string[]; lastReplyAt: Date }[]> {
  if (rootMessageIds.length === 0) return [];

  const rows = await ctx.db
    .select({
      rootMessageId: threads.ownerMessageId,
      authorId: messages.authorId,
      lastAt: max(messages.createdAt),
    })
    .from(messages)
    .innerJoin(threads, eq(threads.id, messages.threadId))
    .where(
      and(
        eq(messages.workspaceId, ctx.workspace.id),
        inArray(threads.ownerMessageId, rootMessageIds),
        isNull(messages.deletedAt),
      ),
    )
    .groupBy(threads.ownerMessageId, messages.authorId);

  const byRoot = new Map<string, { authorId: string | null; lastAt: Date }[]>();
  for (const row of rows) {
    if (!row.rootMessageId || !row.lastAt) continue;
    const list = byRoot.get(row.rootMessageId) ?? [];
    list.push({ authorId: row.authorId, lastAt: new Date(row.lastAt) });
    byRoot.set(row.rootMessageId, list);
  }

  return [...byRoot.entries()].map(([rootMessageId, people]) => {
    people.sort((a, b) => b.lastAt.getTime() - a.lastAt.getTime());
    return {
      rootMessageId,
      participantIds: people
        .map((person) => person.authorId)
        .filter((id): id is string => id !== null)
        .slice(0, SUMMARY_PEOPLE),
      lastReplyAt: people[0]?.lastAt ?? new Date(0),
    };
  });
}
