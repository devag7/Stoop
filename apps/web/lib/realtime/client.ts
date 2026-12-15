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
 * invisible to a component that never knew it happened. The alternative — every
 * component re-subscribing on reconnect — makes every consumer responsible for
 * a failure mode most of them will never think about.
 *
 * Interest is reference counted for the same reason the server's bus is: two
 * components watching one channel is one subscription, and the last one leaving
 * is what releases it.
 */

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

export interface HuddleParticipantFrame {
  connectionId: string;
  userId: string;
  muted: boolean;
  sharing: boolean;
  joinedAt: number;
  seenAt: number;
}

export interface HuddleFrame {
  workspaceId: string;
  channelId: string;
  participants: HuddleParticipantFrame[];
}

/** One WebRTC introduction, from one peer connection to this one. */
export interface RtcFrame {
  workspaceId: string;
  channelId: string;
  from: string;
  fromUserId: string;
  kind: 'offer' | 'answer' | 'candidate' | 'left';
  payload: unknown;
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
  /** Injected so tests can drive a fake. Defaults to the browser's. */
  socketFactory?: (url: string) => WebSocketLike;
  /** Injected so tests do not wait in real time. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /**
   * Hosted only: a fresh ticket for this socket (`realtime.ticket`).
   *
   * The edge is another host and never sees the session cookie, so the first
   * frame on its socket is a ticket, and nothing else is accepted until it
   * answers `ready`. Unset (self-host), the socket is authenticated by the
   * cookie on upgrade and none of this applies.
   */
  authenticate?: () => Promise<string>;
  /**
   * Whether this tab is in the background. Defaults to the page's visibility.
   *
   * A background tab sends no presence heartbeats. On the hosted edge every
   * heartbeat wakes the workspace's Durable Object, and a beat every 10 s never
   * lets it hibernate, so one forgotten tab kept it billed around the clock.
   */
  isHidden?: () => boolean;
  /** Calls `onChange` when the tab is shown or hidden; returns an unsubscribe. */
  onVisibilityChange?: (onChange: () => void) => () => void;
}

/** The edge closed the socket because its ticket was missing, bad or stale. */
export const CLOSE_NEEDS_TICKET = 4401;
/** The edge closed the socket because this person may no longer be here. */
export const CLOSE_REVOKED = 4403;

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
export type HuddleListener = (frame: HuddleFrame) => void;
export type RtcListener = (frame: RtcFrame) => void;
export type RealtimeErrorListener = (error: { code: string; message: string }) => void;

export interface RealtimeClient {
  /** Watch a topic until the returned function is called. */
  /**
   * `onLive` runs each time the server confirms the topic (`ack`): on the first
   * subscribe, and again after every reconnect. Anything committed between the
   * caller's own first read and that moment was published before this socket
   * was listening, so a consumer whose events mean "read again" passes its
   * read here and catches up once.
   */
  subscribe(topic: string, listener: EventListener, onLive?: () => void): () => void;
  /** Watch ephemeral signals on a topic already subscribed to. */
  onSignal(listener: SignalListener): () => void;
  onPresence(listener: PresenceListener): () => void;
  onStateChange(listener: StateListener): () => void;
  /** Who is in a huddle, whenever that changes. */
  onHuddle(listener: HuddleListener): () => void;
  /** One peer's offer, answer, candidate, or departure. */
  onRtc(listener: RtcListener): () => void;
  /** Refusals from the server — a full huddle, a forbidden topic. */
  onError(listener: RealtimeErrorListener): () => void;
  /** Join, leave, refresh, or ask who is in the huddle on a channel. */
  huddle(
    action: 'join' | 'leave' | 'update' | 'roster',
    workspaceId: string,
    channelId: string,
    state?: { muted?: boolean; sharing?: boolean },
  ): void;
  /** Send one WebRTC introduction to one peer. */
  rtc(
    workspaceId: string,
    channelId: string,
    to: string,
    kind: 'offer' | 'answer' | 'candidate',
    payload: unknown,
  ): void;
  /**
   * This socket's own connection id, once the server has named it.
   *
   * The identity a huddle peers on: the same person in two tabs is two peers,
   * and each has to know which of them it is to tell its own offer from
   * somebody else's.
   */
  connectionId(): string | undefined;
  /** ICE servers the operator configured, from the `ready` frame. */
  iceServers(): RTCIceServer[];
  /** Send a cursor or typing indicator. Dropped silently while disconnected. */
  signal(topic: string, kind: 'cursor' | 'typing' | 'selection', detail?: unknown): void;
  /** Heartbeat, and say where this tab is looking. */
  announce(workspaceId: string, location?: { surface: string; id?: string }): void;
  state(): ConnectionState;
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
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as number));
  const socketFactory =
    options.socketFactory ?? ((url: string) => new WebSocket(url) as unknown as WebSocketLike);
  const isHidden =
    options.isHidden ??
    (() => typeof document !== 'undefined' && document.visibilityState === 'hidden');
  const onVisibilityChange =
    options.onVisibilityChange ??
    ((onChange: () => void) => {
      if (typeof document === 'undefined') return () => undefined;
      document.addEventListener('visibilitychange', onChange);
      return () => document.removeEventListener('visibilitychange', onChange);
    });

  /** topic → the listeners that want it. The keys are what we subscribe to. */
  const wanted = new Map<string, Set<EventListener>>();
  /** Per topic: what to run when the server confirms it is listening. */
  const live = new Map<string, Set<() => void>>();
  const signalListeners = new Set<SignalListener>();
  const presenceListeners = new Set<PresenceListener>();
  const stateListeners = new Set<StateListener>();
  const huddleListeners = new Set<HuddleListener>();
  const rtcListeners = new Set<RtcListener>();
  const errorListeners = new Set<RealtimeErrorListener>();

  /**
   * Huddles this tab is in, re-joined on reconnect.
   *
   * A dropped socket must not drop the call. The peer connections survive it —
   * media is peer to peer and does not go through this server — so re-sending
   * `join` puts the tab back on the roster before its TTL expires and nobody
   * sees it leave.
   */
  const joined = new Map<
    string,
    { workspaceId: string; channelId: string; muted: boolean; sharing: boolean }
  >();

  /** Where each tab says it is looking, re-sent on reconnect. */
  const announced = new Map<string, { surface: string; id?: string } | undefined>();

  let socket: WebSocketLike | undefined;
  let state: ConnectionState = 'closed';
  let attempts = 0;
  let reconnectTimer: unknown;
  let presenceTimer: unknown;
  let disposed = false;
  /** Hosted: the edge said `ready`. Nothing but the ticket is sent before it. */
  let authed = false;
  let myConnectionId: string | undefined;
  let ice: RTCIceServer[] = [];

  function setState(next: ConnectionState): void {
    if (state === next) return;
    state = next;
    for (const listener of [...stateListeners]) listener(next);
  }

  function send(frame: unknown): void {
    if (!socket || socket.readyState !== 1) return;
    // Before `ready` the edge would close the socket on anything but the
    // ticket. Whatever matters is recorded in `wanted`, `announced` and
    // `joined`, and is replayed the moment it answers.
    if (options.authenticate && !authed) return;
    socket.send(JSON.stringify(frame));
  }

  /** Re-declare everything this tab was watching, on a socket that can hear it. */
  function replay(): void {
    // A view that never learned the connection dropped must not have to.
    for (const topic of wanted.keys()) send({ t: 'subscribe', topic });
    for (const [workspaceId, location] of announced) {
      send({ t: 'presence', workspaceId, ...(location ? { location } : {}) });
    }
    for (const call of joined.values()) {
      send({
        t: 'huddle',
        action: 'join',
        workspaceId: call.workspaceId,
        channelId: call.channelId,
        muted: call.muted,
        sharing: call.sharing,
      });
    }
  }

  function connect(): void {
    if (disposed || state === 'connecting' || state === 'open') return;
    setState('connecting');

    const authenticate = options.authenticate;
    if (!authenticate) {
      open(undefined);
      return;
    }
    // A new ticket for every connection: one lasts a minute, and the last
    // socket may have been closed precisely because its ticket went stale.
    authenticate().then(
      (ticket) => {
        if (disposed) return;
        open(ticket);
      },
      () => {
        if (disposed) return;
        setState('closed');
        scheduleReconnect();
      },
    );
  }

  function open(ticket: string | undefined): void {
    const next = socketFactory(options.url);
    socket = next;
    authed = false;

    next.onopen = () => {
      if (ticket !== undefined) {
        // The ticket and nothing else; `ready` opens the rest.
        next.send(JSON.stringify({ t: 'auth', ticket }));
        return;
      }
      attempts = 0;
      setState('open');
      replay();
    };

    next.onmessage = (message) => {
      if (typeof message.data !== 'string') return;
      handle(message.data);
    };

    next.onclose = (event) => {
      if (socket === next) socket = undefined;
      authed = false;
      setState('closed');
      const code = (event as { code?: number } | null)?.code;
      if (ticket !== undefined && code === CLOSE_REVOKED) {
        // Not coming back: this person's access to the workspace ended.
        // Reconnecting would only be refused again, forever.
        disposed = true;
        clearTimer(presenceTimer);
        for (const listener of [...errorListeners]) {
          listener({ code: 'revoked', message: 'You no longer have access to this workspace.' });
        }
        return;
      }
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
      case 'ready': {
        myConnectionId = frame.connectionId as string | undefined;
        const servers = frame.iceServers;
        ice = Array.isArray(servers) ? (servers as RTCIceServer[]) : [];
        if (options.authenticate && !authed) {
          // The edge accepted the ticket: now the socket is really open.
          authed = true;
          attempts = 0;
          setState('open');
          replay();
        }
        return;
      }

      case 'huddle': {
        const workspaceId = frame.workspaceId as string | undefined;
        const channelId = frame.channelId as string | undefined;
        const participants = frame.participants as HuddleParticipantFrame[] | undefined;
        if (!workspaceId || !channelId || !Array.isArray(participants)) return;
        for (const listener of [...huddleListeners]) {
          listener({ workspaceId, channelId, participants });
        }
        return;
      }

      case 'rtc': {
        const rtcFrame = frame as unknown as RtcFrame;
        if (typeof rtcFrame.from !== 'string' || typeof rtcFrame.channelId !== 'string') return;
        for (const listener of [...rtcListeners]) listener(rtcFrame);
        return;
      }

      case 'error': {
        const code = frame.code as string | undefined;
        const message = frame.message as string | undefined;
        if (!code) return;
        for (const listener of [...errorListeners]) {
          listener({ code, message: message ?? 'the server refused that' });
        }
        return;
      }

      case 'event': {
        const event = frame.event as RealtimeEventFrame | undefined;
        if (!event || typeof event.topic !== 'string') return;

        // Every event reaches its listeners, including the echo of a change
        // this tab made: listeners re-read, so an echo costs one refetch.
        // Dropping events by sequence number (a "fence", removed Dec 2) lost
        // real ones, because one write's events share a number: a reaction's
        // notification arrived first and the reaction itself was dropped.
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
          if (topic.includes(`:${workspaceId}:`)) {
            wanted.delete(topic);
            live.delete(topic);
          }
        }
        announced.delete(workspaceId);
        return;
      }

      case 'ack': {
        const topic = frame.topic as string | undefined;
        if (!topic) return;
        for (const catchUp of [...(live.get(topic) ?? [])]) catchUp();
        return;
      }

      default:
        return;
    }
  }

  function announceAll(): void {
    for (const [workspaceId, location] of announced) {
      send({ t: 'presence', workspaceId, ...(location ? { location } : {}) });
    }
  }

  // Back in the foreground: say so at once rather than up to a beat later.
  const stopWatchingVisibility = onVisibilityChange(() => {
    if (!isHidden()) announceAll();
  });

  presenceTimer = setTimer(function beat() {
    // In the background, let presence age out (the server's TTL is two beats)
    // so the edge object can hibernate between real events.
    if (!isHidden()) announceAll();
    // A re-`join` is the huddle heartbeat — one timer, not two, and the same
    // frame the client would send anyway. Stop sending it and the server ages
    // this tab out of the call, which is exactly what should happen to a
    // browser that has gone away without saying so.
    for (const call of joined.values()) {
      send({
        t: 'huddle',
        action: 'join',
        workspaceId: call.workspaceId,
        channelId: call.channelId,
        muted: call.muted,
        sharing: call.sharing,
      });
    }
    presenceTimer = setTimer(beat, PRESENCE_INTERVAL_MS);
  }, PRESENCE_INTERVAL_MS);

  connect();

  return {
    subscribe(topic, listener, onLive) {
      if (onLive) {
        const callbacks = live.get(topic);
        if (callbacks) callbacks.add(onLive);
        else live.set(topic, new Set([onLive]));
      }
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
        if (onLive) live.get(topic)?.delete(onLive);
        const current = wanted.get(topic);
        if (!current) return;
        current.delete(listener);
        if (current.size > 0) return;
        wanted.delete(topic);
        live.delete(topic);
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

    onHuddle(listener) {
      huddleListeners.add(listener);
      return () => huddleListeners.delete(listener);
    },

    onRtc(listener) {
      rtcListeners.add(listener);
      return () => rtcListeners.delete(listener);
    },

    onError(listener) {
      errorListeners.add(listener);
      return () => errorListeners.delete(listener);
    },

    huddle(action, workspaceId, channelId, state) {
      const key = `${workspaceId}/${channelId}`;
      if (action === 'leave') {
        joined.delete(key);
      } else if (action !== 'roster') {
        const existing = joined.get(key);
        joined.set(key, {
          workspaceId,
          channelId,
          muted: state?.muted ?? existing?.muted ?? false,
          sharing: state?.sharing ?? existing?.sharing ?? false,
        });
      }

      const current = joined.get(key);
      send({
        t: 'huddle',
        action,
        workspaceId,
        channelId,
        ...(current ? { muted: current.muted, sharing: current.sharing } : {}),
      });
    },

    rtc(workspaceId, channelId, to, kind, payload) {
      send({ t: 'rtc', workspaceId, channelId, to, kind, payload });
    },

    connectionId: () => myConnectionId,
    iceServers: () => ice,

    signal(topic, kind, detail) {
      send({ t: 'signal', topic, kind, ...(detail ? { detail } : {}) });
    },

    announce(workspaceId, location) {
      announced.set(workspaceId, location);
      send({ t: 'presence', workspaceId, ...(location ? { location } : {}) });
    },

    state: () => state,

    close() {
      disposed = true;
      clearTimer(reconnectTimer);
      clearTimer(presenceTimer);
      stopWatchingVisibility();
      wanted.clear();
      live.clear();
      announced.clear();
      joined.clear();
      socket?.close();
      socket = undefined;
      setState('closed');
    },
  };
}
