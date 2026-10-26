import {
  type Database,
  type NotificationType,
  and,
  bumpWorkspaceEventSeq,
  eq,
  members,
  notifications,
  withWorkspaceScope,
} from '@sprintwire/db';
import { type RealtimeBus, createEvent, topics } from '@sprintwire/realtime';
import type { FastifyBaseLogger } from 'fastify';

/**
 * A notification written by the server's own timer rather than by a request.
 *
 * A request does this through `notify()` in the procedure layer, with a context
 * the choke point built. A timer has no request, so this does the same three
 * things by hand and keeps them in the same order: write the row inside the
 * workspace's scope, take the workspace's next write number in that same
 * transaction, and only after it commits tell the person's open tabs.
 *
 * Do-not-disturb defers the *interruption*, not the notification: the row is
 * always written, and only the live push is skipped, so the inbox has it waiting
 * when they come back. Same rule as `notify()`.
 */
export interface TimerNotification {
  userId: string;
  type: NotificationType;
  entityType: 'message' | 'work_item' | 'document' | 'channel';
  entityId: string;
  title: string;
  body?: string | undefined;
  url?: string | undefined;
  metadata?: Record<string, unknown> | undefined;
}

export async function notifyFromTimer(
  options: { db: Database; bus?: RealtimeBus | undefined; log: FastifyBaseLogger },
  workspaceId: string,
  entry: TimerNotification,
  now: Date,
): Promise<void> {
  const event = await withWorkspaceScope(options.db, workspaceId, async (tx) => {
    await tx.insert(notifications).values({
      workspaceId,
      userId: entry.userId,
      // Nobody caused it: the clock did.
      actorType: 'system',
      type: entry.type,
      entityType: entry.entityType,
      entityId: entry.entityId,
      title: entry.title,
      ...(entry.body ? { body: entry.body } : {}),
      ...(entry.url ? { url: entry.url } : {}),
      ...(entry.metadata ? { metadata: entry.metadata } : {}),
    });

    const [member] = await tx
      .select({ dndUntil: members.dndUntil })
      .from(members)
      .where(and(eq(members.workspaceId, workspaceId), eq(members.userId, entry.userId)))
      .limit(1);
    if (member?.dndUntil && member.dndUntil.getTime() > now.getTime()) return null;

    return createEvent({
      seq: await bumpWorkspaceEventSeq(tx, workspaceId),
      workspaceId,
      topic: topics.user(workspaceId, entry.userId),
      type: 'notification.created',
      // Thin on purpose, like every notification event: the client fetches the
      // inbox through a procedure, where access is checked again.
      payload: { type: entry.type, entityType: entry.entityType, entityId: entry.entityId },
      actorOrigin: 'scheduled',
    });
  });

  if (event && options.bus) {
    // The write committed; a failed push means a tab is stale until its next
    // refetch, which is not worth failing the delivery over.
    await options.bus.publish(event).catch((error: unknown) => {
      options.log.warn({ err: error }, 'could not announce a timer notification');
    });
  }
}
