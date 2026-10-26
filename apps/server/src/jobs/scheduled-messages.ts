import { appRouter, createCallerFactory } from '@sprintwire/api';
import type { Context } from '@sprintwire/api';
import { type Database, eq, sql, workspaces } from '@sprintwire/db';
import type { RealtimeBus } from '@sprintwire/realtime';
import type { FastifyBaseLogger } from 'fastify';

import { notifyFromTimer } from './notify.js';

/**
 * "Send later", coming due.
 *
 * The message is posted by calling `message.send` **as the author** — the same
 * procedure, the same choke point, the same mentions, notifications and realtime
 * event as if they had pressed Enter at that moment. So a scheduled message is
 * held to the rules of the time it is *sent*: a channel archived in the
 * meantime, or a person removed from it, makes it fail visibly rather than post
 * where the author could no longer speak.
 *
 * ## Claiming
 *
 * The claim (migration 0012) is a lease: it marks the row `sending` and stamps
 * `claimed_at`. A process that dies mid-send leaves a row whose lease expires,
 * and it is picked up again — while `FOR UPDATE SKIP LOCKED` keeps two replicas
 * off the same row. The attempt count bounds it, so a message that crashes the
 * process every time is given up on rather than retried for ever.
 *
 * ## Failing
 *
 * A failure is recorded on the row in the words the procedure used, and the
 * author is told in their inbox. Nothing is retried silently: a message that
 * quietly did not go is the failure this feature must not have.
 */

const BATCH = 20;
/** Long enough that a slow send is not started twice; short enough that a crash is not a day's outage. */
const LEASE_MINUTES = 5;
const MAX_ATTEMPTS = 3;

export interface DueScheduledMessage extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  author_id: string;
  channel_id: string;
  reply_to_message_id: string | null;
  body: string;
  body_rich: Record<string, unknown> | null;
  mentions: unknown[];
  attempts: number;
}

export interface ScheduledMessageJobOptions {
  db: Database;
  bus?: RealtimeBus | undefined;
  log: FastifyBaseLogger;
}

export interface ScheduledMessageJob {
  /** One pass. Exposed so a test can drive it without waiting. */
  tick(now?: Date): Promise<number>;
}

export function createScheduledMessageJob(
  options: ScheduledMessageJobOptions,
): ScheduledMessageJob {
  const { db, log } = options;
  const createCaller = createCallerFactory(appRouter);

  async function finish(
    id: string,
    status: 'sent' | 'failed',
    sentMessageId: string | null,
    failure: string | null,
  ): Promise<void> {
    // Bound parameters throughout: the failure text is whatever a procedure
    // said, the one value here that is not ours.
    await db.execute(sql`
      select public.sprintwire_finish_scheduled_message(
        ${id}::uuid,
        ${status}::public.scheduled_message_status,
        ${sentMessageId}::uuid,
        ${failure}
      )
    `);
  }

  async function tellAuthor(row: DueScheduledMessage, reason: string, now: Date): Promise<void> {
    const [workspace] = await db
      .select({ slug: workspaces.slug })
      .from(workspaces)
      .where(eq(workspaces.id, row.workspace_id))
      .limit(1);

    await notifyFromTimer(
      { db, bus: options.bus, log },
      row.workspace_id,
      {
        userId: row.author_id,
        type: 'reminder',
        entityType: 'channel',
        entityId: row.channel_id,
        title: 'Your scheduled message was not sent',
        body: reason,
        ...(workspace ? { url: `/w/${workspace.slug}/drafts` } : {}),
        metadata: { scheduledMessageId: row.id },
      },
      now,
    );
  }

  async function sendOne(row: DueScheduledMessage, now: Date): Promise<boolean> {
    if (row.attempts > MAX_ATTEMPTS) {
      const reason = `It could not be sent after ${MAX_ATTEMPTS} attempts.`;
      await finish(row.id, 'failed', null, reason);
      await tellAuthor(row, reason, now);
      return false;
    }

    // No session exists at this hour, so the context is built the way the
    // agent scheduler builds one: a human actor, the author, and the bus, so the
    // message reaches open tabs like any other.
    const context: Context = {
      db,
      ...(options.bus ? { bus: options.bus } : {}),
      session: { userId: row.author_id, email: 'scheduled-message' },
      actor: { kind: 'human', userId: row.author_id },
      request: {},
      observed: {},
    };

    try {
      const sent = await createCaller(context).message.send({
        workspaceId: row.workspace_id,
        channelId: row.channel_id,
        ...(row.reply_to_message_id ? { replyToMessageId: row.reply_to_message_id } : {}),
        body: row.body,
        ...(row.body_rich ? { bodyRich: row.body_rich } : {}),
        mentions: (row.mentions ?? []) as never,
      });
      await finish(row.id, 'sent', sent.id, null);
      return true;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      log.warn({ err: error, scheduledMessage: row.id }, 'a scheduled message could not be sent');
      await finish(row.id, 'failed', null, reason.slice(0, 500));
      await tellAuthor(row, reason.slice(0, 500), now);
      return false;
    }
  }

  return {
    async tick(now = new Date()) {
      const due = await db.execute<DueScheduledMessage>(sql`
        select * from public.sprintwire_claim_due_scheduled_messages(
          ${now.toISOString()}::timestamptz,
          make_interval(mins => ${LEASE_MINUTES}),
          ${BATCH}
        )
      `);

      // Sequentially: each send takes a workspace write number, and there is no
      // rush measured in less than a tick.
      let sent = 0;
      for (const row of due) {
        try {
          if (await sendOne(row, now)) sent++;
        } catch (error) {
          // Even recording the failure failed. The lease expires and it is
          // tried again; what must not happen is this taking the rest down.
          log.error(
            { err: error, scheduledMessage: row.id },
            'could not finish a scheduled message',
          );
        }
      }

      if (due.length > 0) log.info({ due: due.length, sent }, 'processed scheduled messages');
      return sent;
    },
  };
}
