/**
 * The hosted mode's bus: publishing is an HTTP call to the edge.
 *
 * On Vercel there is no process that outlives a request, so nothing can hold a
 * Valkey subscription and nothing needs to — the sockets live in Durable
 * Objects at the edge. A procedure's committed events are posted there in one
 * signed request, and the edge fans them out to the workspace's sockets.
 *
 * Subscribing is meaningless here and refuses loudly: anything in the app that
 * tried to listen on this bus would silently hear nothing, which is the worst
 * way for it to fail.
 *
 * Publish failures are logged and swallowed by the caller, as they are for the
 * Valkey bus: the write has already committed, and a missed live update is
 * recovered by the next fetch. Failing the request would tell the user their
 * change was lost when it was not.
 */

import type { RealtimeBus, Subscription } from './bus.js';
import type { RealtimeEvent } from './events.js';
import { signedFetch } from './internal-auth.js';

/** The most events one request carries; a bulk edit is split rather than refused. */
export const MAX_EVENTS_PER_PUBLISH = 200;

export interface HttpBusOptions {
  /** `https://rt.example.com/internal/publish` */
  url: string;
  /** Shared with the edge as `EDGE_INTERNAL_KEY`. */
  secret: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export interface BatchingBus extends RealtimeBus {
  /** One request for everything a transaction committed. */
  publishMany(events: readonly RealtimeEvent[]): Promise<void>;
}

export function createHttpBus(options: HttpBusOptions): BatchingBus {
  let closed = false;

  async function send(events: readonly RealtimeEvent[]): Promise<void> {
    if (closed) throw new Error('realtime: the bus is closed.');
    for (let i = 0; i < events.length; i += MAX_EVENTS_PER_PUBLISH) {
      const batch = events.slice(i, i + MAX_EVENTS_PER_PUBLISH);
      const response = await signedFetch(
        options.secret,
        options.url,
        { events: batch },
        { fetch: options.fetch, timeoutMs: options.timeoutMs ?? 5000 },
      );
      if (!response.ok) {
        throw new Error(`realtime: the edge refused a publish (${response.status}).`);
      }
    }
  }

  return {
    publish: (event) => send([event]),
    publishMany: (events) => (events.length === 0 ? Promise.resolve() : send(events)),
    subscribe(): Promise<Subscription> {
      return Promise.reject(
        new Error(
          'realtime: the HTTP bus only publishes — sockets are held at the edge in hosted mode.',
        ),
      );
    },
    size: () => 0,
    async close() {
      closed = true;
    },
  };
}
