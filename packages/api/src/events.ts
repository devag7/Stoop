/**
 * How a procedure announces that something changed.
 *
 * A router calls `ctx.emit(...)`. It does not publish, it does not know what a
 * bus is, and it does not choose a sequence number — it states what happened and
 * on which topic. The choke point does the rest, which is what keeps three
 * guarantees true without asking eighty-five procedures to remember them:
 *
 *  1. **Nothing is published until it has committed.** A publish inside the
 *     transaction lets a subscriber read a change that has not landed — and if
 *     the transaction then rolls back, one that never will.
 *  2. **Every event carries the workspace's commit-ordered sequence number.**
 *     Assigned once per request, at the end, from the one counter.
 *  3. **A failed procedure publishes nothing.** Emission is a statement of
 *     intent; the middleware decides whether that intent survived.
 *
 * The alternative — routers calling a publisher directly — was rejected for the
 * same reason as a second path to the database. It works until one procedure
 * forgets to wait for the commit, and that one is impossible to find from the
 * symptom, which is an occasional stale card on somebody else's screen.
 */

import { type RealtimeBus, type RealtimeEvent, type Topic, createEvent } from '@stoop/realtime';

/** What a router says. Everything else is filled in for it. */
export interface PendingEvent<TPayload = unknown> {
  topic: Topic;
  /** Dotted, entity-first: `workItem.moved`. */
  type: string;
  payload: TPayload;
}

export interface EventCollector {
  emit(event: PendingEvent): void;
  /** How many are queued. The middleware skips the counter entirely at zero. */
  readonly size: number;
  /** Stamp the queued events with the sequence this transaction was given. */
  stamp(seq: number): RealtimeEvent[];
}

export interface CollectorOptions {
  workspaceId: string;
  /** Recorded on every event so a client can recognise its own echo. */
  actorId?: string;
  /**
   * What caused these changes, when it was not a person acting directly.
   *
   * The automation engine reads it and ignores anything an automation caused,
   * which is what stops a rule reacting to its own writes. Absent for a human.
   */
  actorOrigin?: 'assistant' | 'mcp' | 'scheduled' | 'automation';
}

export function createEventCollector(options: CollectorOptions): EventCollector {
  const pending: PendingEvent[] = [];

  return {
    emit(event) {
      pending.push(event);
    },

    get size() {
      return pending.length;
    },

    stamp(seq) {
      // `createEvent` refuses a topic belonging to another workspace, so a
      // router that built one from the wrong id fails here — inside the
      // transaction, before anything is published, rather than by delivering a
      // tenant's change to a channel someone else is listening on.
      return pending.map((event) =>
        createEvent({
          seq,
          workspaceId: options.workspaceId,
          topic: event.topic,
          type: event.type,
          payload: event.payload,
          ...(options.actorId ? { actorId: options.actorId } : {}),
          ...(options.actorOrigin ? { actorOrigin: options.actorOrigin } : {}),
        }),
      );
    },
  };
}

/**
 * Hand the committed events to the bus.
 *
 * Failures are swallowed deliberately, and this is the one place in the
 * procedure layer where that is right. The write has committed: the user's
 * change is durable and their own client already has it. Turning "Valkey blinked"
 * into a failed mutation would undo nothing — the row is written — and would
 * report a data loss that did not happen. The cost of the swallow is that other
 * people's screens are briefly stale until their next refetch, which is exactly
 * what realtime is an optimisation over.
 */
export async function publishAll(
  bus: RealtimeBus | undefined,
  events: RealtimeEvent[],
  onError?: (error: unknown, event: RealtimeEvent) => void,
): Promise<void> {
  // No bus configured is the single-process case, and the state of the world
  // until the gateway lands. Not an error, and not worth logging per event.
  if (!bus || events.length === 0) return;

  if (bus.publishMany) {
    await bus.publishMany(events).catch((error: unknown) => {
      for (const event of events) onError?.(error, event);
    });
    return;
  }

  await Promise.all(
    events.map((event) =>
      bus.publish(event).catch((error: unknown) => {
        onError?.(error, event);
      }),
    ),
  );
}
