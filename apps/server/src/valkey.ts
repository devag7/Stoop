/**
 * The Valkey connections.
 *
 * Three of them, and the count is not arbitrary. A client in subscribe mode
 * cannot run ordinary commands — a Redis protocol rule, not a library
 * preference — so fan-out needs one connection that only listens and one that
 * only publishes. Presence needs a third because it issues ordinary commands
 * and must not be blocked behind either.
 *
 * ## Valkey is optional, and the app must boot without it
 *
 * A self-hoster's stack comes up in whatever order Docker feels like, and
 * `install.sh` promises one command. A server that refused to start because
 * Valkey was not ready yet would turn a five-second race into a failed install.
 * So connection failure is reported and retried, never fatal: the app serves
 * every request it can, and live updates begin working when Valkey does.
 *
 * That is the same trade `/api/health` already makes for object storage —
 * degraded is a state, not an outage.
 */

import Redis, { type RedisOptions } from 'ioredis';

export interface ValkeyConnections {
  publisher: Redis;
  subscriber: Redis;
  /** Ordinary commands: presence, and anything else that is not pub/sub. */
  commands: Redis;
  /** True once at least one connection has been established. */
  ready(): boolean;
  close(): Promise<void>;
}

export interface ValkeyOptions {
  url: string;
  /** Where connection trouble is reported. */
  onError?: (error: Error, role: string) => void;
}

function options(role: string): RedisOptions {
  return {
    /**
     * Keep trying, with a ceiling.
     *
     * ioredis gives up after `maxRetriesPerRequest` by default, which is right
     * for a request-scoped client and wrong for a long-lived one: a subscriber
     * that stops retrying is a fan-out that is silently dead until someone
     * restarts the process. Backing off to ten seconds keeps a downed Valkey
     * from becoming a busy loop.
     */
    retryStrategy: (attempt) => Math.min(attempt * 200, 10_000),
    maxRetriesPerRequest: null,
    /**
     * Do not queue commands while disconnected.
     *
     * The alternative is a queue that grows for as long as Valkey is down and
     * then floods it on reconnect with presence heartbeats that are now minutes
     * stale. Realtime data is only interesting while it is current; failing the
     * command and moving on is the honest behaviour.
     */
    enableOfflineQueue: false,
    lazyConnect: true,
    connectionName: `sprintwire:${role}`,
  };
}

export function createValkeyConnections({ url, onError }: ValkeyOptions): ValkeyConnections {
  let connected = false;

  const make = (role: string): Redis => {
    const client = new Redis(url, options(role));

    // Unhandled 'error' on an EventEmitter throws. A Valkey that is briefly
    // unreachable would take the whole process down with it — which is exactly
    // the failure this module exists to avoid.
    client.on('error', (error: Error) => onError?.(error, role));
    client.on('ready', () => {
      connected = true;
    });

    // Deliberately not awaited. `lazyConnect` means this starts the attempt and
    // ioredis keeps retrying on its own; blocking boot on it would make the
    // health check wait for an optional dependency.
    void client.connect().catch((error: Error) => onError?.(error, role));

    return client;
  };

  const publisher = make('publisher');
  const subscriber = make('subscriber');
  const commands = make('commands');

  return {
    publisher,
    subscriber,
    commands,
    ready: () => connected,
    async close() {
      // `quit` waits for in-flight commands; `disconnect` does not. On a client
      // that never connected, `quit` rejects — hence the settle.
      await Promise.allSettled([publisher.quit(), subscriber.quit(), commands.quit()]);
    },
  };
}
