'use client';

import {
  type ConnectionState,
  type PresentUser,
  type RealtimeClient,
  type RealtimeEventFrame,
  createRealtimeClient,
} from '@/lib/realtime/client';
import { type Fence, createFence } from '@/lib/realtime/fence';
import { createRoutedClient } from '@/lib/realtime/routed';
import { trpc } from '@/lib/trpc';
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';

/**
 * One socket for the tab, shared by everything that renders in it.
 *
 * A socket per component would mean a socket per channel, per document and per
 * inbox — each with its own handshake, its own reconnect timer, and its own
 * membership check on the server. The gateway caps topics per connection for
 * exactly that reason; the client should not be the thing that hits the cap.
 *
 * ## The fence lives here, not in the socket
 *
 * It has two writers: the socket, and every tRPC response (see `trpc.ts`).
 * Neither owns it. Hanging it off the provider is what lets the HTTP client and
 * the socket agree about what this tab has already seen without either
 * importing the other.
 */

interface RealtimeContextValue {
  client: RealtimeClient | null;
  fence: Fence;
  state: ConnectionState;
  /**
   * Hosted: the edge Worker's origin, where live updates and document rooms
   * are. Null on a self-hosted install, where both are on the app itself.
   */
  edgeUrl: string | null;
}

const RealtimeContext = createContext<RealtimeContextValue | null>(null);

/**
 * The fence, before React exists.
 *
 * `createTrpcClient` runs during module evaluation and needs somewhere to
 * record the counters it reads off responses — which is earlier than any
 * provider can mount. A module-level instance is the honest answer: there is
 * one tab, one server, and one counter per workspace in it.
 */
export const fence = createFence();

export function RealtimeProvider({
  edgeUrl = null,
  children,
}: {
  edgeUrl?: string | null;
  children: React.ReactNode;
}) {
  const [state, setState] = useState<ConnectionState>('closed');
  const clientRef = useRef<RealtimeClient | null>(null);
  const [version, force] = useState(0);
  const utils = trpc.useUtils();
  const ticketsRef = useRef(utils.client.realtime.ticket);
  ticketsRef.current = utils.client.realtime.ticket;

  useEffect(() => {
    // Hosted: one socket per workspace on the edge, each opened with a ticket,
    // because the edge is another host and never sees the session cookie.
    const client = edgeUrl
      ? createRoutedClient({
          edgeUrl,
          fence,
          ticket: async (workspaceId) => (await ticketsRef.current.mutate({ workspaceId })).ticket,
        })
      : createRealtimeClient({ url: realtimeUrl(), fence });
    clientRef.current = client;
    const stop = client.onStateChange(setState);
    // The provider rendered before the client existed; one re-render hands it
    // to the consumers that mounted in the meantime.
    force((n) => n + 1);

    return () => {
      stop();
      client.close();
      clientRef.current = null;
    };
  }, [edgeUrl]);

  // `version` as well as `state`: a hosted client stays `closed` until
  // something subscribes, and nothing can subscribe to a client it was never
  // handed. Keyed on `state` alone, the routed client never reached anyone.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` is the re-render that hands over the client.
  const value = useMemo<RealtimeContextValue>(
    () => ({ client: clientRef.current, fence, state, edgeUrl }),
    [state, version, edgeUrl],
  );

  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}

export function useRealtime(): RealtimeContextValue {
  const value = useContext(RealtimeContext);
  if (!value) {
    throw new Error('useRealtime must be used inside <RealtimeProvider>.');
  }
  return value;
}

/**
 * Watch a topic for as long as this component is mounted.
 *
 * `onEvent` is held in a ref rather than in the dependency list. A handler that
 * closes over props changes identity on every render, and putting it in the
 * deps would unsubscribe and resubscribe on each one — a stream of frames to
 * the server, and a window between them where an event goes nowhere.
 */
export function useTopic(
  topic: string | undefined,
  onEvent: (event: RealtimeEventFrame) => void,
  /**
   * Read again once the subscription is live (and after each reconnect).
   * For consumers whose events mean "something changed, refetch": a change
   * committed after their first read but before the server was listening
   * would otherwise stay invisible until the next one.
   */
  onLive?: () => void,
) {
  const { client } = useRealtime();
  const handler = useRef(onEvent);
  handler.current = onEvent;
  const catchUp = useRef(onLive);
  catchUp.current = onLive;
  const wantsCatchUp = Boolean(onLive);

  useEffect(() => {
    if (!client || !topic) return;
    return client.subscribe(
      topic,
      (event) => handler.current(event),
      wantsCatchUp ? () => catchUp.current?.() : undefined,
    );
  }, [client, topic, wantsCatchUp]);
}

/**
 * Who else is here, and where they are looking.
 *
 * Announcing is also the heartbeat, so a tab that stays open keeps its avatar
 * without a second timer. The server ages entries out rather than trusting a
 * goodbye, which is what makes a crashed browser disappear on its own.
 */
export function usePresence(
  workspaceId: string | undefined,
  location?: { surface: string; id?: string },
): PresentUser[] {
  const { client } = useRealtime();
  const [users, setUsers] = useState<PresentUser[]>([]);

  const surface = location?.surface;
  const locationId = location?.id;

  useEffect(() => {
    if (!client || !workspaceId) return;

    const stop = client.onPresence((id, present) => {
      if (id === workspaceId) setUsers(present);
    });
    client.announce(
      workspaceId,
      surface ? { surface, ...(locationId ? { id: locationId } : {}) } : undefined,
    );

    return () => {
      stop();
      setUsers([]);
    };
  }, [client, workspaceId, surface, locationId]);

  return users;
}

/**
 * Who is online in a workspace, without announcing anything.
 *
 * For the sidebar's presence dots. It only listens: announcing from here would
 * overwrite the location a channel or document view announced for this tab, and
 * the "who is here" list on that view would lose this person. Presence frames
 * arrive whenever anyone in the workspace heartbeats, so the set fills in
 * within one heartbeat of any view announcing.
 */
export function useOnlineUserIds(workspaceId: string | undefined): ReadonlySet<string> {
  const { client } = useRealtime();
  const [online, setOnline] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    if (!client || !workspaceId) return;
    const stop = client.onPresence((id, present) => {
      if (id === workspaceId) setOnline(new Set(present.map((user) => user.userId)));
    });
    return () => {
      stop();
      setOnline(new Set());
    };
  }, [client, workspaceId]);

  return online;
}

/**
 * Where the gateway is.
 *
 * The page's own origin in production, where one process serves the app and the
 * API — which is also what makes the cookie ride along with the handshake and
 * the server's origin check pass.
 *
 * In a split-origin development or end-to-end setup the API is a separate
 * process, and the Next rewrites that hide that for HTTP cannot hide it for a
 * WebSocket: an upgrade is not something an HTTP proxy rule can forward. So the
 * socket dials the API directly, using the origin `next.config.ts` exposes.
 * Cookies are scoped by host and not by port, so the session still travels.
 */
function realtimeUrl(): string {
  const configured = process.env.NEXT_PUBLIC_STOOP_API_ORIGIN;
  const base = configured && configured.length > 0 ? configured : window.location.origin;
  return `${base.replace(/^http/, 'ws')}/api/realtime`;
}
