import {
  type Database,
  and,
  documents,
  eq,
  messages,
  sql,
  threads,
  withWorkspaceScope,
  workItems,
  workspaces,
} from '@sprintwire/db';
import type { RealtimeBus } from '@sprintwire/realtime';
import type { FastifyBaseLogger } from 'fastify';

import { type TimerNotification, notifyFromTimer } from './notify.js';

/**
 * "Remind me about this", coming due.
 *
 * Saving something with a time is the whole feature; this is the half that
 * makes the time mean something. The claim (migration 0012) stamps
 * `reminded_at` as it takes each row, so a reminder is delivered once however
 * many replicas are asking, and a crash after the claim loses one nudge rather
 * than repeating it forever — the right way round for a reminder.
 */

/** Claimed per pass. A bound on how much one instance takes on at once. */
const BATCH = 50;

export interface DueReminder extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  user_id: string;
  message_id: string | null;
  work_item_id: string | null;
  document_id: string | null;
  note: string | null;
}

export interface ReminderJobOptions {
  db: Database;
  bus?: RealtimeBus | undefined;
  log: FastifyBaseLogger;
}

export interface ReminderJob {
  /** One pass. Exposed so a test can drive it without waiting. */
  tick(now?: Date): Promise<number>;
}

const firstLine = (text: string, max = 90): string => {
  const line = text.split('\n', 1)[0]?.trim() ?? '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

export function createReminderJob(options: ReminderJobOptions): ReminderJob {
  const { db, log } = options;

  /**
   * What the reminder is about, in words and as a link — or null when the thing
   * has been deleted since, in which case there is nothing to be reminded of.
   */
  async function describe(row: DueReminder): Promise<TimerNotification | null> {
    return withWorkspaceScope(db, row.workspace_id, async (tx) => {
      const [workspace] = await tx
        .select({ slug: workspaces.slug })
        .from(workspaces)
        .where(eq(workspaces.id, row.workspace_id))
        .limit(1);
      if (!workspace) return null;
      const base = `/w/${workspace.slug}`;
      const note = row.note?.trim() || undefined;

      if (row.message_id) {
        const [message] = await tx
          .select({
            id: messages.id,
            body: messages.body,
            channelId: messages.channelId,
            ownerType: threads.ownerType,
            ownerMessageId: threads.ownerMessageId,
          })
          .from(messages)
          .innerJoin(threads, eq(threads.id, messages.threadId))
          .where(and(eq(messages.id, row.message_id), sql`${messages.deletedAt} is null`))
          .limit(1);
        if (!message?.channelId) return null;

        // A reply lives in a thread, so the link opens that thread; a channel
        // message is linked to directly and the timeline scrolls to it.
        const url =
          message.ownerType === 'message' && message.ownerMessageId
            ? `${base}/c/${message.channelId}?thread=${message.ownerMessageId}`
            : `${base}/c/${message.channelId}?m=${message.id}`;

        return {
          userId: row.user_id,
          type: 'reminder',
          entityType: 'message',
          entityId: message.id,
          title: `Reminder: ${firstLine(message.body)}`,
          body: note,
          url,
          metadata: { savedItemId: row.id },
        };
      }

      if (row.work_item_id) {
        const [item] = await tx
          .select({ id: workItems.id, title: workItems.title })
          .from(workItems)
          .where(and(eq(workItems.id, row.work_item_id), sql`${workItems.deletedAt} is null`))
          .limit(1);
        if (!item) return null;
        return {
          userId: row.user_id,
          type: 'reminder',
          entityType: 'work_item',
          entityId: item.id,
          title: `Reminder: ${firstLine(item.title)}`,
          body: note,
          url: `${base}/i/${item.id}`,
          metadata: { savedItemId: row.id },
        };
      }

      if (row.document_id) {
        const [document] = await tx
          .select({ id: documents.id, title: documents.title })
          .from(documents)
          .where(and(eq(documents.id, row.document_id), sql`${documents.deletedAt} is null`))
          .limit(1);
        if (!document) return null;
        return {
          userId: row.user_id,
          type: 'reminder',
          entityType: 'document',
          entityId: document.id,
          title: `Reminder: ${firstLine(document.title)}`,
          body: note,
          url: `${base}/d/${document.id}`,
          metadata: { savedItemId: row.id },
        };
      }

      return null;
    });
  }

  return {
    async tick(now = new Date()) {
      const due = await db.execute<DueReminder>(sql`
        select * from public.sprintwire_claim_due_reminders(
          ${now.toISOString()}::timestamptz,
          ${BATCH}
        )
      `);

      let delivered = 0;
      for (const row of due) {
        // One bad row must not hold up the rest, and it is already stamped
        // reminded, so it will not come round again.
        try {
          const entry = await describe(row);
          if (!entry) continue;
          await notifyFromTimer({ db, bus: options.bus, log }, row.workspace_id, entry, now);
          delivered++;
        } catch (error) {
          log.error({ err: error, savedItem: row.id }, 'could not deliver a reminder');
        }
      }

      if (delivered > 0) log.info({ count: delivered }, 'delivered reminders');
      return delivered;
    },
  };
}
