import {
  type ConnectionState,
  type EventListener,
  type HuddleListener,
  type PresenceListener,
  type RealtimeClient,
  type RealtimeClientOptions,
  type RealtimeErrorListener,
  type RtcListener,
  type SignalListener,
  type StateListener,
  createRealtimeClient,
} from './client';
import { socketOrigin } from './config';
import { type Fence, createFence } from './fence';

/**
 * Live updates on the hosted edition, where each workspace is its own socket.
 *
 * The edge keeps one hub per workspace (`apps/edge`, `/realtime?ws=<id>`), and
 * a ticket names one workspace, so a tab in two workspaces holds two sockets.
 * This presents them as the one `RealtimeClient` the app already uses: every
 * call names its workspace, directly or in its topic (`stp:1:<workspace>:…`),
 * and goes to that workspace's socket, which is opened, with a ticket, the
 * first time something asks for it. Listeners hear every socket, including
 * ones opened later.
 */

export interface RoutedClientOptions {
  /** The edge Worker's origin, `https://rt.example.com`. */
  edgeUrl: string;
  /** A fresh ticket for one workspace's socket (`realtime.ticket`). */
  ticket: (workspaceId: string) => Promise<string>;
  fence?: Fence;
  socketFactory?: RealtimeClientOptions['socketFactory'];
  setTimer?: RealtimeClientOptions['setTimer'];
  clearTimer?: RealtimeClientOptions['clearTimer'];
}

/** `stp:1:<workspaceId>:<scope>…` → the workspace, or undefined. */
export function workspaceOfTopic(topic: string): string | undefined {
  const [prefix, version, workspaceId] = topic.split(':');
  return prefix === 'stp' && version === '1' && workspaceId ? workspaceId : undefined;
}

type Registrar<L> = (client: RealtimeClient, listener: L) => () => void;

export function createRoutedClient(options: RoutedClientOptions): RealtimeClient {
  const fence = options.fence ?? createFence();
  const base = socketOrigin(options.edgeUrl.replace(/\/+$/, ''));
  const sockets = new Map<string, RealtimeClient>();
  let disposed = false;
  let state: ConnectionState = 'closed';

  /**
   * One kind of listener, attached to every socket now and to each one opened
   * later, and detached from all of them by the function it returns.
   */
  function fanOut<L>(register: Registrar<L>) {
    const attached = new Map<L, Map<RealtimeClient, () => void>>();
    return {
      add(listener: L): () => void {
        const stops = new Map<RealtimeClient, () => void>();
        for (const client of sockets.values()) stops.set(client, register(client, listener));
        attached.set(listener, stops);
        return () => {
          for (const stop of stops.values()) stop();
          attached.delete(listener);
        };
      },
      attach(client: RealtimeClient) {
        for (const [listener, stops] of attached) {
          if (!stops.has(client)) stops.set(client, register(client, listener));
        }
      },
    };
  }

  const signals = fanOut<SignalListener>((c, l) => c.onSignal(l));
  const presence = fanOut<PresenceListener>((c, l) => c.onPresence(l));
  const huddles = fanOut<HuddleListener>((c, l) => c.onHuddle(l));
  const rtcs = fanOut<RtcListener>((c, l) => c.onRtc(l));
  const errors = fanOut<RealtimeErrorListener>((c, l) => c.onError(l));
  const stateListeners = new Set<StateListener>();

  /** Open only when every socket is; closed when there are none. */
  function recompute(): void {
    const states = [...sockets.values()].map((client) => client.state());
    const next: ConnectionState =
      states.length === 0 || states.every((s) => s === 'closed')
        ? 'closed'
        : states.every((s) => s === 'open')
          ? 'open'
          : 'connecting';
    if (next === state) return;
    state = next;
    for (const listener of [...stateListeners]) listener(next);
  }

  function socketFor(workspaceId: string): RealtimeClient | undefined {
    if (disposed) return undefined;
    const existing = sockets.get(workspaceId);
    if (existing) return existing;

    const client = createRealtimeClient({
      url: `${base}/realtime?ws=${encodeURIComponent(workspaceId)}`,
      fence,
      authenticate: () => options.ticket(workspaceId),
      ...(options.socketFactory ? { socketFactory: options.socketFactory } : {}),
      ...(options.setTimer ? { setTimer: options.setTimer } : {}),
      ...(options.clearTimer ? { clearTimer: options.clearTimer } : {}),
    });
    sockets.set(workspaceId, client);
    client.onStateChange(recompute);
    for (const kind of [signals, presence, huddles, rtcs, errors]) kind.attach(client);
    recompute();
    return client;
  }

  return {
    subscribe(topic, listener: EventListener, onLive) {
      const workspaceId = workspaceOfTopic(topic);
      const client = workspaceId ? socketFor(workspaceId) : undefined;
      return client ? client.subscribe(topic, listener, onLive) : () => undefined;
    },

    onSignal: (listener) => signals.add(listener),
    onPresence: (listener) => presence.add(listener),
    onHuddle: (listener) => huddles.add(listener),
    onRtc: (listener) => rtcs.add(listener),
    onError: (listener) => errors.add(listener),

    onStateChange(listener) {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },

    huddle(action, workspaceId, channelId, huddleState) {
      socketFor(workspaceId)?.huddle(action, workspaceId, channelId, huddleState);
    },

    rtc(workspaceId, channelId, to, kind, payload) {
      socketFor(workspaceId)?.rtc(workspaceId, channelId, to, kind, payload);
    },

    signal(topic, kind, detail) {
      const workspaceId = workspaceOfTopic(topic);
      if (workspaceId) socketFor(workspaceId)?.signal(topic, kind, detail);
    },

    announce(workspaceId, location) {
      socketFor(workspaceId)?.announce(workspaceId, location);
    },

    // Per socket on the edge; nothing in the app asks for these without a
    // workspace, so the first socket's answer is as good as any.
    connectionId: () => [...sockets.values()][0]?.connectionId(),
    iceServers: () => [...sockets.values()][0]?.iceServers() ?? [],

    state: () => state,
    fence,

    close() {
      disposed = true;
      for (const client of sockets.values()) client.close();
      sockets.clear();
      recompute();
    },
  };
}
