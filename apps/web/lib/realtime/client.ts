/**
 * The browser's end of the gateway.
 *
 * Deliberately not React. A socket outlives any component that happens to be
 * mounted, reconnects on its own schedule, and has to survive a route change
 * without dropping what it was watching — none of which is a rendering concern.
 * The React layer subscribes and unsubscribes; everything about staying
 * connected lives here, and is testable without a DOM.
 *
 * ## Subscriptions are declarations, not commands
 *
 * A caller says "I want this topic for as long as I exist". The client holds
 * that intent and re-sends it after every reconnect, so a dropped connection is
 * invisible to a board that never knew it happened. The alternative — every
 * component re-subscribing on reconnect — makes every consumer responsible for
 * a failure mode most of them will never think about.
 *
 * Interest is reference counted for the same reason the server's bus is: two
 * components watching one board is one subscription, and the last one leaving
 * is what releases it.
 */

import { type Fence, createFence } from './fence';

export interface RealtimeEventFrame {
  v: number;
  id: string;
  seq: number;
  workspaceId: string;
  topic: string;
  type: string;
  actorId?: string;
  at: string;
  payload: unknown;
}

export interface SignalFrame {
  topic: string;
  kind: string;
  userId: string;
  connectionId: string;
  detail?: unknown;
}

export interface PresentUser {
  userId: string;
  connections: number;
  locations: { surface: string; id?: string }[];
  seenAt: number;
}

export type ConnectionState = 'connecting' | 'open' | 'closed';

export interface RealtimeClientOptions {
  url: string;
  fence?: Fence;
  /** Injected so tests can drive a fake. Defaults to the browser's. */
  socketFactory?: (url: string) => WebSocketLike;
  /** Injected so tests do not wait in real time. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/** The slice of `WebSocket` this uses. Keeps the fake in tests small. */
export interface WebSocketLike {
  readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((event: unknown) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
}

export type EventListener = (event: RealtimeEventFrame) => void;
export type SignalListener = (signal: SignalFrame) => void;
export type StateListener = (state: ConnectionState) => void;
export type PresenceListener = (workspaceId: string, users: PresentUser[]) => void;

export interface RealtimeClient {
  /** Watch a topic until the returned function is called. */
  subscribe(topic: string, listener: EventListener): () => void;
  /** Watch ephemeral signals on a topic already subscribed to. */
  onSignal(listener: SignalListener): () => void;
  onPresence(listener: PresenceListener): () => void;
  onStateChange(listener: StateListener): () => void;
  /** Send a cursor or typing indicator. Dropped silently while disconnected. */
  signal(topic: string, kind: 'cursor' | 'typing' | 'selection', detail?: unknown): void;
  /** Heartbeat, and say where this tab is looking. */
  announce(workspaceId: string, location?: { surface: string; id?: string }): void;
  state(): ConnectionState;
  fence: Fence;
  close(): void;
}

/**
 * Reconnect backoff.
 *
 * A server restart drops every socket at once, and the whole team's browsers
 * try to come back in the same instant. Growing delays with jitter spreads that
 * out; without the jitter they simply retry in lockstep and the second wave
 * arrives as synchronised as the first.
 */
const BACKOFF_MS = [250, 500, 1_000, 2_000, 5_000, 10_000];

/** How often to tell the server this tab is still here. Half the server's TTL. */
const PRESENCE_INTERVAL_MS = 10_000;

export function createRealtimeClient(options: RealtimeClientOptions): RealtimeClient {
  const fence = options.fence ?? createFence();
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as number));
  const socketFactory =
    options.socketFactory ?? ((url: string) => new WebSocket(url) as unknown as WebSocketLike);

  /** topic → the listeners that want it. The keys are what we subscribe to. */
  const wanted = new Map<string, Set<EventListener>>();
  const signalListeners = new Set<SignalListener>();
  const presenceListeners = new Set<PresenceListener>();
  const stateListeners = new Set<StateListener>();

  /** Where each tab says it is looking, re-sent on reconnect. */
  const announced = new Map<string, { surface: string; id?: string } | undefined>();

  let socket: WebSocketLike | undefined;
  let state: ConnectionState = 'closed';
  let attempts = 0;
  let reconnectTimer: unknown;
  let presenceTimer: unknown;
  let disposed = false;

  function setState(next: ConnectionState): void {
    if (state === next) return;
    state = next;
    for (const listener of [...stateListeners]) listener(next);
  }

  function send(frame: unknown): void {
    if (!socket || socket.readyState !== 1) return;
    socket.send(JSON.stringify(frame));
  }

  function connect(): void {
    if (disposed || state === 'connecting' || state === 'open') return;
    setState('connecting');

    const next = socketFactory(options.url);
    socket = next;

    next.onopen = () => {
      attempts = 0;
      setState('open');

      // Re-declare everything this tab was watching. A board that never learned
      // the connection dropped must not have to.
      for (const topic of wanted.keys()) send({ t: 'subscribe', topic });
      for (const [workspaceId, location] of announced) {
        send({ t: 'presence', workspaceId, ...(location ? { location } : {}) });
      }
    };

    next.onmessage = (message) => {
      if (typeof message.data !== 'string') return;
      handle(message.data);
    };

    next.onclose = () => {
      socket = undefined;
      setState('closed');
      scheduleReconnect();
    };

    next.onerror = () => {
      // `onclose` always follows, and reconnecting from both would open two
      // sockets for one failure.
    };
  }

  function scheduleReconnect(): void {
    if (disposed) return;
    const base = BACKOFF_MS[Math.min(attempts, BACKOFF_MS.length - 1)] ?? 10_000;
    attempts += 1;
    // Full jitter. A fixed delay reconnects the whole fleet in lockstep, which
    // is how a server that just restarted gets knocked over again.
    const delay = Math.random() * base;
    reconnectTimer = setTimer(connect, delay);
  }

  function handle(raw: string): void {
    let frame: { t?: string } & Record<string, unknown>;
    try {
      frame = JSON.parse(raw) as { t?: string } & Record<string, unknown>;
    } catch {
      return;
    }

    switch (frame.t) {
      case 'event': {
        const event = frame.event as RealtimeEventFrame | undefined;
        if (!event || typeof event.topic !== 'string') return;

        // The echo of a change this tab already made. See `fence.ts`: dropping
        // it is what stops a card the user dragged from settling twice.
        if (fence.isEcho(event.workspaceId, event.seq)) return;
        fence.record(event.workspaceId, event.seq);

        for (const listener of [...(wanted.get(event.topic) ?? [])]) listener(event);
        return;
      }

      case 'signal': {
        const signal = frame as unknown as SignalFrame;
        for (const listener of [...signalListeners]) listener(signal);
        return;
      }

      case 'presence': {
        const workspaceId = frame.workspaceId as string | undefined;
        const users = frame.users as PresentUser[] | undefined;
        if (!workspaceId || !users) return;
        for (const listener of [...presenceListeners]) listener(workspaceId, users);
        return;
      }

      case 'revoked': {
        // Access ended while connected. Dropping the topics locally keeps this
        // tab from re-declaring them on the next reconnect and being refused in
        // a loop.
        const workspaceId = frame.workspaceId as string | undefined;
        if (!workspaceId) return;
        for (const topic of [...wanted.keys()]) {
          if (topic.includes(`:${workspaceId}:`)) wanted.delete(topic);
        }
        announced.delete(workspaceId);
        return;
      }

      default:
        return;
    }
  }

  presenceTimer = setTimer(function beat() {
    for (const [workspaceId, location] of announced) {
      send({ t: 'presence', workspaceId, ...(location ? { location } : {}) });
    }
    presenceTimer = setTimer(beat, PRESENCE_INTERVAL_MS);
  }, PRESENCE_INTERVAL_MS);

  connect();

  return {
    subscribe(topic, listener) {
      const listeners = wanted.get(topic);
      if (listeners) {
        listeners.add(listener);
      } else {
        wanted.set(topic, new Set([listener]));
        // Only the first caller sends the frame. The rest are already covered
        // by the subscription it opened.
        send({ t: 'subscribe', topic });
      }

      let released = false;
      return () => {
        if (released) return;
        released = true;
        const current = wanted.get(topic);
        if (!current) return;
        current.delete(listener);
        if (current.size > 0) return;
        wanted.delete(topic);
        send({ t: 'unsubscribe', topic });
      };
    },

    onSignal(listener) {
      signalListeners.add(listener);
      return () => signalListeners.delete(listener);
    },

    onPresence(listener) {
      presenceListeners.add(listener);
      return () => presenceListeners.delete(listener);
    },

    onStateChange(listener) {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },

    signal(topic, kind, detail) {
      send({ t: 'signal', topic, kind, ...(detail ? { detail } : {}) });
    },

    announce(workspaceId, location) {
      announced.set(workspaceId, location);
      send({ t: 'presence', workspaceId, ...(location ? { location } : {}) });
    },

    state: () => state,
    fence,

    close() {
      disposed = true;
      clearTimer(reconnectTimer);
      clearTimer(presenceTimer);
      wanted.clear();
      announced.clear();
      socket?.close();
      socket = undefined;
      setState('closed');
    },
  };
}
