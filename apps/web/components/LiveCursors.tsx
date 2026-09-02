'use client';

import { useRealtime } from '@/components/RealtimeProvider';
import { useSession } from '@/lib/auth-client';
import { type RefObject, useEffect, useState } from 'react';

/**
 * Other people's pointers, over a shared surface.
 *
 * ## Coordinates are fractions, not pixels
 *
 * A pixel position is only meaningful on the screen it was measured on. Sending
 * `(840, 300)` to a colleague with a narrower window puts their colleague's
 * pointer somewhere else entirely — usually over a different card, which is
 * worse than showing nothing, because it is confidently wrong.
 *
 * So what travels is a fraction of the surface's own box. Both ends multiply by
 * their own width and height, and the pointer lands on the same *card* at any
 * window size, which is what someone is pointing at.
 *
 * ## Everything here is disposable
 *
 * Cursors are never stored, never sequenced and never replayed. A position from
 * two seconds ago is worse than none, so a peer who goes quiet simply fades out
 * rather than being reconciled with anything.
 */

/** Stop drawing someone who has not moved for this long. */
const STALE_AFTER_MS = 5_000;

/** No more than this often, however fast the mouse moves. ~20/second. */
const SEND_EVERY_MS = 50;

interface Peer {
  userId: string;
  connectionId: string;
  x: number;
  y: number;
  seenAt: number;
}

export interface LiveCursorsProps {
  /** The topic to exchange positions on. Must already be subscribed. */
  topic: string | undefined;
  /** The surface positions are measured against. */
  surfaceRef: RefObject<HTMLElement | null>;
}

export function LiveCursors({ topic, surfaceRef }: LiveCursorsProps) {
  const { client } = useRealtime();
  const { data: session } = useSession();
  const [peers, setPeers] = useState<Peer[]>([]);

  const selfId = session?.user?.id;

  // Send.
  useEffect(() => {
    const surface = surfaceRef.current;
    if (!client || !topic || !surface) return;

    let last = 0;
    const onMove = (event: PointerEvent) => {
      const now = Date.now();
      if (now - last < SEND_EVERY_MS) return;
      last = now;

      const box = surface.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) return;

      client.signal(topic, 'cursor', {
        x: (event.clientX - box.left) / box.width,
        y: (event.clientY - box.top) / box.height,
      });
    };

    // On the surface, not the window: a pointer somewhere else on the page is
    // not pointing at this board, and sending it would draw a cursor hovering
    // over a card nobody is looking at.
    surface.addEventListener('pointermove', onMove);
    return () => surface.removeEventListener('pointermove', onMove);
  }, [client, topic, surfaceRef]);

  // Receive.
  useEffect(() => {
    if (!client || !topic) return;

    return client.onSignal((signal) => {
      if (signal.topic !== topic || signal.kind !== 'cursor') return;
      if (signal.userId === selfId) return;

      const detail = signal.detail as { x?: unknown; y?: unknown } | undefined;
      // Read into locals: the narrowing above does not survive into the
      // updater closure below, and the values arrived off a socket, so they are
      // `unknown` until something checks them.
      const x = detail?.x;
      const y = detail?.y;
      if (typeof x !== 'number' || typeof y !== 'number') return;
      // A peer with a bug — or a hand-written frame — should not be able to
      // paint outside the board.
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      if (x < 0 || x > 1 || y < 0 || y > 1) return;

      setPeers((current) => {
        // Keyed by connection, not by user: someone with two windows open has
        // two pointers, and collapsing them would make one jump between them.
        const rest = current.filter((peer) => peer.connectionId !== signal.connectionId);
        return [
          ...rest,
          {
            userId: signal.userId,
            connectionId: signal.connectionId,
            x,
            y,
            seenAt: Date.now(),
          },
        ];
      });
    });
  }, [client, topic, selfId]);

  // Forget whoever has gone quiet.
  useEffect(() => {
    const timer = setInterval(() => {
      const cutoff = Date.now() - STALE_AFTER_MS;
      setPeers((current) => {
        const fresh = current.filter((peer) => peer.seenAt > cutoff);
        // Returning a new array unconditionally would re-render this component
        // every second for as long as the board is open.
        return fresh.length === current.length ? current : fresh;
      });
    }, 1_000);

    return () => clearInterval(timer);
  }, []);

  if (peers.length === 0) return null;

  return (
    <div
      // Purely decorative and never interactive: a pointer that could be
      // clicked would swallow clicks meant for the card underneath it.
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden"
    >
      {peers.map((peer) => (
        <span
          key={peer.connectionId}
          className="absolute size-3 rounded-full border border-surface"
          style={{
            left: `${peer.x * 100}%`,
            top: `${peer.y * 100}%`,
            backgroundColor: colorFor(peer.userId),
            transform: 'translate(-50%, -50%)',
            // Enough to smooth the gaps between throttled updates, short enough
            // that the pointer still feels attached to a hand.
            transition: 'left 80ms linear, top 80ms linear',
          }}
        />
      ))}
    </div>
  );
}

/** The same hues, derived the same way, as the document editor's carets. */
const CURSOR_COLORS = ['#c2703f', '#3f7dc2', '#3fa06b', '#8b5cc7', '#c74d6b', '#b08a2e'];

function colorFor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  return CURSOR_COLORS[hash % CURSOR_COLORS.length] ?? '#c2703f';
}
