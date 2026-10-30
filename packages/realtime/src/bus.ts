/**
 * Fan-out.
 *
 * One process holds hundreds of sockets watching a few dozen boards. Valkey
 * should see one subscription per topic per process, not one per socket, and it
 * should see an unsubscribe the moment the last watcher goes — not whenever a
 * garbage collector gets round to it. That is the "reference-counted resources"
 * pattern in docs/PROJECT.md §4, and it is the whole job of this file.
 *
 * ## Why the client is a parameter
 *
 * This package names no Redis library. `RealtimeBus` is built from two small
 * ports that an `ioredis` connection satisfies structurally, and `apps/server`
 * supplies real ones. Three things fall out of that: the tests here exercise the
 * refcounting rather than a mock of somebody's client, the dependency lives at
 * the edge that actually opens sockets, and swapping the transport later is a
 * change in one constructor call.
 *
 * A subscriber connection is separate from the publisher because a client in
 * subscribe mode cannot run ordinary commands — that is a Redis protocol
 * constraint, not a preference.
 */

import { type RealtimeEvent, type Topic, readEvent } from './events.js';

/* -------------------------------------------------------------------------- */
/*  Ports                                                                      */
/* -------------------------------------------------------------------------- */

/** The publishing half. `ioredis` satisfies this. */
export interface PublisherClient {
  publish(channel: string, message: string): Promise<unknown>;
}

/** The subscribing half. `ioredis` satisfies this. */
export interface SubscriberClient {
  subscribe(channel: string): Promise<unknown>;
  unsubscribe(channel: string): Promise<unknown>;
  on(event: 'message', listener: (channel: string, message: string) => void): unknown;
}

export type Listener = (event: RealtimeEvent) => void;

/**
 * A live subscription.
 *
 * `release` is idempotent on purpose. A socket can close while an error handler
 * is already tearing the same subscription down, and a double decrement would
 * unsubscribe a topic that other sockets are still watching — a fan-out that
 * silently stops for everyone, triggered by one client's bad day.
 */
export interface Subscription {
  release(): Promise<void>;
}

export interface RealtimeBus {
  publish(event: RealtimeEvent): Promise<void>;
  /**
   * Everything one transaction committed, in one go. Optional: the HTTP bus to
   * the hosted edge has it (one signed request instead of one per event); the
   * Valkey and in-memory buses publish one at a time.
   */
  publishMany?(events: readonly RealtimeEvent[]): Promise<void>;
  subscribe(topic: Topic, listener: Listener): Promise<Subscription>;
  /** How many topics this process currently holds. Diagnostics and tests. */
  size(): number;
  close(): Promise<void>;
}

export interface ValkeyBusOptions {
  publisher: PublisherClient;
  subscriber: SubscriberClient;
  /**
   * Where a listener's own exception goes.
   *
   * One misbehaving listener must not stop the others on the same topic, and it
   * must not take down the process — but it must not vanish either. Defaults to
   * `console.error`; `apps/server` passes the request logger.
   */
  onListenerError?: (error: unknown, event: RealtimeEvent) => void;
}

interface TopicState {
  listeners: Set<Listener>;
  /**
   * In-flight `SUBSCRIBE` or `UNSUBSCRIBE`.
   *
   * Held so that a second caller for the same topic waits on the first command
   * rather than issuing its own. Without it, two sockets opening the same board
   * in the same tick send two SUBSCRIBEs, and a subscribe arriving behind an
   * unsubscribe can leave the process believing it is subscribed when Valkey has
   * just dropped it — a topic that goes quiet with no error anywhere.
   */
  pending: Promise<void> | null;
}

export function createValkeyBus(options: ValkeyBusOptions): RealtimeBus {
  const { publisher, subscriber } = options;
  const onListenerError =
    options.onListenerError ??
    ((error, event) => {
      console.error(`realtime: listener for ${event.type} on ${event.topic} threw`, error);
    });

  const topics = new Map<string, TopicState>();
  let closed = false;

  subscriber.on('message', (channel, message) => {
    const state = topics.get(channel);
    if (!state || state.listeners.size === 0) return;

    // Parsed against the channel it arrived on. `readEvent` rejects an event
    // that names a different topic or a different workspace, which is the shape
    // a cross-tenant delivery would take.
    const event = readEvent(channel, message);
    if (!event) return;

    // Snapshotted: a listener may release its own subscription while being
    // called, and mutating the set mid-iteration would skip its neighbour.
    for (const listener of [...state.listeners]) {
      try {
        listener(event);
      } catch (error) {
        onListenerError(error, event);
      }
    }
  });

  /**
   * Run `command` for a topic, serialised behind whatever is already in flight
   * for it.
   *
   * Every SUBSCRIBE and UNSUBSCRIBE for one topic goes through here, so they can
   * never overlap or land out of order.
   */
  async function serialise(state: TopicState, command: () => Promise<unknown>): Promise<void> {
    const previous = state.pending ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        await command();
      });
    state.pending = next;
    try {
      await next;
    } finally {
      // Only clear if nothing newer queued behind this one.
      if (state.pending === next) state.pending = null;
    }
  }

  return {
    async publish(event) {
      if (closed) throw new Error('realtime: the bus is closed.');
      await publisher.publish(event.topic, JSON.stringify(event));
    },

    async subscribe(topic, listener) {
      if (closed) throw new Error('realtime: the bus is closed.');

      let state = topics.get(topic);
      if (!state) {
        state = { listeners: new Set(), pending: null };
        topics.set(topic, state);
      }

      const first = state.listeners.size === 0;
      state.listeners.add(listener);

      if (first) {
        try {
          await serialise(state, () => subscriber.subscribe(topic));
        } catch (error) {
          // Leave nothing half-registered: a listener attached to a topic the
          // process is not actually subscribed to would look connected and
          // receive nothing at all.
          state.listeners.delete(listener);
          if (state.listeners.size === 0) topics.delete(topic);
          throw error;
        }
      } else {
        // Wait for the first caller's SUBSCRIBE, so `subscribe()` resolving
        // means the same thing for everyone: messages from here on are ours.
        await state.pending?.catch(() => undefined);
      }

      let released = false;
      return {
        async release() {
          if (released) return;
          released = true;

          const current = topics.get(topic);
          if (!current) return;

          current.listeners.delete(listener);
          if (current.listeners.size > 0) return;

          topics.delete(topic);
          if (closed) return;
          await serialise(current, () => subscriber.unsubscribe(topic));
        },
      };
    },

    size() {
      return topics.size;
    },

    async close() {
      if (closed) return;
      closed = true;

      const held = [...topics.keys()];
      topics.clear();
      // Best effort: the connection is about to go anyway, and a failure to
      // unsubscribe from a socket we are closing is not worth propagating over
      // whatever is actually shutting the process down.
      await Promise.allSettled(held.map((channel) => subscriber.unsubscribe(channel)));
    },
  };
}

/* -------------------------------------------------------------------------- */
/*  In-memory                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * A bus with no Valkey behind it.
 *
 * For a single-process test that wants to assert what a subscriber saw, and for
 * `pnpm dev` without a container running. Not for production: two app processes
 * sharing one database and not one bus is exactly the split-brain the fan-out
 * exists to prevent, so `apps/server` never constructs this.
 */
export function createInMemoryBus(): RealtimeBus {
  const topics = new Map<string, Set<Listener>>();
  let closed = false;

  return {
    async publish(event) {
      if (closed) throw new Error('realtime: the bus is closed.');
      // Round-tripped through the same parser the real transport uses, so a
      // payload that would not survive serialisation fails in tests too.
      const received = readEvent(event.topic, JSON.stringify(event));
      if (!received) return;
      for (const listener of [...(topics.get(event.topic) ?? [])]) listener(received);
    },

    async subscribe(topic, listener) {
      if (closed) throw new Error('realtime: the bus is closed.');

      const listeners = topics.get(topic) ?? new Set<Listener>();
      listeners.add(listener);
      topics.set(topic, listeners);

      let released = false;
      return {
        async release() {
          if (released) return;
          released = true;
          const current = topics.get(topic);
          if (!current) return;
          current.delete(listener);
          if (current.size === 0) topics.delete(topic);
        },
      };
    },

    size() {
      return topics.size;
    },

    async close() {
      closed = true;
      topics.clear();
    },
  };
}
