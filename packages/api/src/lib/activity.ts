import {
  type ActorType,
  activityLog,
  and,
  eq,
  inArray,
  members,
  notifications,
} from '@sprintwire/db';
import { topics } from '@sprintwire/realtime';
import type { WorkspaceContext } from '../context.js';

/**
 * What happened, and who needs to know.
 *
 * Two tables and one rule: both are written inside the mutation's own
 * transaction, never after it.
 *
 * The rule matters more than it looks. A history that can disagree with the
 * thing it describes is worse than no history — it is a record people will
 * check when something has gone wrong, and finding it wrong is how they stop
 * checking. Writing afterwards, in a job or a hook, buys throughput and pays
 * for it in exactly the moment the log is most needed: the request that failed
 * halfway is the one whose activity row must not exist.
 *
 * The same goes for a notification. "You were assigned this" delivered for an
 * assignment that rolled back is not a stale notification, it is a false one.
 *
 * ## Why this is not the realtime event
 *
 * `ctx.emit` announces a change to whoever is looking right now, is dropped if
 * nobody is, and never touches Postgres. Activity and notifications are the
 * durable half: they are what someone reads when they come back tomorrow. The
 * two carry similar-sounding payloads and answer completely different
 * questions, which is why neither is derived from the other.
 */

export interface ActivityEntry {
  entityType: NonNullable<typeof activityLog.$inferInsert.entityType>;
  entityId: string;
  /** `<entity>.<action>`: `work_item.state_changed`, `document.created`. */
  action: string;
  projectId?: string;
  /** The column that changed, when this is a field update. */
  field?: string;
  oldValue?: unknown;
  newValue?: unknown;
  metadata?: Record<string, unknown>;
}

export interface NotificationEntry {
  /** Recipient. */
  userId: string;
  type: NonNullable<typeof notifications.$inferInsert.type>;
  entityType: NonNullable<typeof notifications.$inferInsert.entityType>;
  entityId: string;
  title: string;
  body?: string;
  /** In-app deep link. Relative, so it survives the instance being renamed. */
  url?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Record one change in the feed.
 *
 * One row per field, not one per request. A work item whose state and assignee
 * both changed produces two rows, because "changed the state to In Progress" and
 * "assigned it to Ada" are two things a person reads separately — and a single
 * row holding a diff of the whole entity is one nobody can render without
 * knowing which fields the writer happened to include.
 */
export async function recordActivity(ctx: WorkspaceContext, entry: ActivityEntry): Promise<void> {
  await ctx.db.insert(activityLog).values({
    workspaceId: ctx.workspace.id,
    ...(entry.projectId ? { projectId: entry.projectId } : {}),
    actorId: ctx.actor.userId,
    actorType: actorTypeOf(ctx),
    entityType: entry.entityType,
    entityId: entry.entityId,
    action: entry.action,
    ...(entry.field ? { field: entry.field } : {}),
    ...(entry.oldValue !== undefined ? { oldValue: entry.oldValue } : {}),
    ...(entry.newValue !== undefined ? { newValue: entry.newValue } : {}),
    ...(entry.metadata ? { metadata: entry.metadata } : {}),
  });
}

/**
 * Notify people, and tell their open tabs.
 *
 * Recipients are de-duplicated and the actor is removed from them. Nobody wants
 * to be told they assigned something to themselves, and one person appearing
 * twice in a list of watchers should not be two rows in their inbox.
 */
export async function notify(ctx: WorkspaceContext, entries: NotificationEntry[]): Promise<void> {
  const wanted = entries.filter((entry) => entry.userId !== ctx.actor.userId);

  const seen = new Set<string>();
  const unique = wanted.filter((entry) => {
    // Same person, same thing, same reason is one notification however many
    // paths led to it — a mention inside a comment on an item you are assigned
    // to should not arrive three times.
    const key = `${entry.userId}:${entry.type}:${entry.entityType}:${entry.entityId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  if (unique.length === 0) return;

  await ctx.db.insert(notifications).values(
    unique.map((entry) => ({
      workspaceId: ctx.workspace.id,
      userId: entry.userId,
      actorId: ctx.actor.userId,
      actorType: actorTypeOf(ctx),
      type: entry.type,
      entityType: entry.entityType,
      entityId: entry.entityId,
      title: entry.title,
      ...(entry.body ? { body: entry.body } : {}),
      ...(entry.url ? { url: entry.url } : {}),
      ...(entry.metadata ? { metadata: entry.metadata } : {}),
    })),
  );

  /**
   * Who is not to be interrupted right now.
   *
   * The row above was written for everybody — do-not-disturb defers the
   * interruption, it does not lose the notification. What is skipped is the
   * live push, so a badge does not appear and a tab does not react while
   * somebody is in focus time; the inbox has it waiting when they come back.
   *
   * Read once for the whole batch rather than per recipient: a mention of four
   * people is one query, not four.
   */
  const quiet = new Set<string>();
  const recipients = [...new Set(unique.map((entry) => entry.userId))];
  const paused = await ctx.db
    .select({ userId: members.userId, dndUntil: members.dndUntil })
    .from(members)
    .where(and(eq(members.workspaceId, ctx.workspace.id), inArray(members.userId, recipients)));

  const now = Date.now();
  for (const member of paused) {
    if (member.dndUntil && member.dndUntil.getTime() > now) quiet.add(member.userId);
  }

  // One event per recipient, on their own stream.
  //
  // Not the workspace topic: a notification is addressed to one person, and
  // putting it where everyone can subscribe would make the whole team's inbox
  // readable by anyone who knew the channel name. `mayWatch` in the gateway
  // refuses a `user` topic that is not your own for exactly this.
  for (const entry of unique) {
    if (quiet.has(entry.userId)) continue;
    ctx.emit({
      topic: topics.user(ctx.workspace.id, entry.userId),
      type: 'notification.created',
      // Deliberately thin. The payload travels to a socket that may belong to a
      // session whose access changed a moment ago; the client fetches the inbox
      // through a procedure, where membership is checked again.
      payload: { type: entry.type, entityType: entry.entityType, entityId: entry.entityId },
    });
  }
}

/**
 * How the actor is described in the record.
 *
 * An agent's writes are attributed to the agent rather than to the person who
 * prompted it. Someone reading their history should be able to tell what they
 * did from what was done on their behalf — the audit question §7 exists to make
 * answerable.
 */
function actorTypeOf(ctx: WorkspaceContext): ActorType {
  return ctx.actor.kind === 'agent' ? 'agent' : 'user';
}
