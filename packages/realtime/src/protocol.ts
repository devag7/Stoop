/**
 * What a socket may say, and what it hears back.
 *
 * Every inbound frame is parsed before anything acts on it. A WebSocket has no
 * schema, no method, and no status code — it is a pipe carrying whatever the
 * client felt like sending, from a browser we do not control, on a connection
 * that stays open for hours. The procedure layer gets Zod at its door for the
 * same reason, and this is the same door.
 *
 * Frames are deliberately small and boring. The interesting decisions —
 * whether this socket may watch that topic, what happens when a membership is
 * revoked — belong to the gateway, and a protocol that tried to express them
 * would be a second authorization model.
 */

import { z } from 'zod';

/** Reject anything larger before parsing it. A cursor frame is ~100 bytes. */
export const MAX_FRAME_BYTES = 16 * 1024;

/* -------------------------------------------------------------------------- */
/*  Client → server                                                            */
/* -------------------------------------------------------------------------- */

/**
 * A client-chosen correlation id, echoed back on the ack or the error.
 *
 * Optional: a client that never inspects the reply should not have to invent
 * one, and a client that does gets to match them up without a queue.
 */
const requestId = z.string().min(1).max(64).optional();

const subscribe = z.object({
  t: z.literal('subscribe'),
  id: requestId,
  topic: z.string().min(1).max(256),
});

const unsubscribe = z.object({
  t: z.literal('unsubscribe'),
  id: requestId,
  topic: z.string().min(1).max(256),
});

/**
 * "I am still here, and this is where I am looking."
 *
 * Doubles as the presence heartbeat, so an idle tab with a board open keeps its
 * avatar without the client having to run a second timer.
 */
const presence = z.object({
  t: z.literal('presence'),
  id: requestId,
  workspaceId: z.string().uuid(),
  location: z
    .object({
      surface: z.string().min(1).max(32),
      id: z.string().min(1).max(64).optional(),
    })
    .optional(),
});

/**
 * A cursor, a caret, a "someone is typing".
 *
 * Never stored and never sequenced: it describes where a person is *now*, and a
 * position from two seconds ago is worse than none, because it draws a pointer
 * where nobody is. `detail` is opaque — the surface that drew it interprets it,
 * and putting a shape here would make every new surface a protocol change.
 */
const signal = z.object({
  t: z.literal('signal'),
  topic: z.string().min(1).max(256),
  kind: z.enum(['cursor', 'typing', 'selection']),
  detail: z.record(z.string(), z.unknown()).optional(),
});

/**
 * Huddle control.
 *
 * `join` doubles as the heartbeat: a client already in a huddle re-sends it on
 * a timer, which refreshes the roster TTL. That means one frame keeps a
 * participant alive rather than two, and a client that stops sending it drops
 * out of the call on its own — which is what has to happen when a laptop lid
 * closes and no goodbye is ever sent.
 */
const huddle = z.object({
  t: z.literal('huddle'),
  id: requestId,
  action: z.enum(['join', 'leave', 'update', 'roster']),
  workspaceId: z.string().uuid(),
  channelId: z.string().uuid(),
  muted: z.boolean().optional(),
  sharing: z.boolean().optional(),
});

/**
 * One WebRTC introduction, addressed to exactly one other connection.
 *
 * `payload` is opaque on purpose: it is an `RTCSessionDescriptionInit` or an
 * `RTCIceCandidateInit`, both of which are the browser's shapes and not ours.
 * Describing them here would put a second, drifting copy of the WebRTC spec in
 * a Zod schema; the browser rejects a malformed one at `setRemoteDescription`,
 * which is the only check that means anything.
 *
 * Larger than a cursor — an SDP offer with a dozen codecs runs to a few
 * kilobytes — but still well inside `MAX_FRAME_BYTES`.
 */
const rtc = z.object({
  t: z.literal('rtc'),
  workspaceId: z.string().uuid(),
  channelId: z.string().uuid(),
  /** The peer connection this is for. */
  to: z.string().min(1).max(64),
  kind: z.enum(['offer', 'answer', 'candidate']),
  payload: z.unknown(),
});

const ping = z.object({ t: z.literal('ping'), id: requestId });

export const clientFrameSchema = z.discriminatedUnion('t', [
  subscribe,
  unsubscribe,
  presence,
  signal,
  huddle,
  rtc,
  ping,
]);

export type ClientFrame = z.infer<typeof clientFrameSchema>;

/**
 * Parse one inbound frame.
 *
 * Returns a reason rather than throwing, because every outcome here is a normal
 * thing for a socket to do — an old client, a truncated send, a probe — and
 * none of them is worth an exception in a hot path.
 */
export function readClientFrame(
  raw: string,
): { ok: true; frame: ClientFrame } | { ok: false; reason: string } {
  if (raw.length > MAX_FRAME_BYTES) {
    return { ok: false, reason: 'that message is too large' };
  }

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, reason: 'that message is not JSON' };
  }

  const parsed = clientFrameSchema.safeParse(json);
  if (!parsed.success) {
    return { ok: false, reason: 'that message is not a frame this server understands' };
  }

  return { ok: true, frame: parsed.data };
}

/* -------------------------------------------------------------------------- */
/*  Server → client                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Why a frame was refused.
 *
 * `forbidden` covers both "you are not a member" and "that topic is not yours
 * to watch", and does so deliberately: distinguishing them would let a client
 * probe for which workspaces exist, which is the same reason a non-member gets
 * NOT_FOUND rather than FORBIDDEN from the procedure layer.
 */
export type ServerErrorCode =
  | 'bad_frame'
  | 'forbidden'
  | 'unknown_topic'
  | 'too_many_topics'
  | 'rate_limited'
  /** The huddle is at its mesh ceiling. Distinct from `forbidden`: try later. */
  | 'huddle_full'
  /** The server cannot do this at all right now — huddles with no Valkey. */
  | 'unavailable';

export type ServerFrame =
  /**
   * `iceServers` is here rather than in the web build because it is an
   * operator's decision, not a compile-time one: a LAN install needs none, a
   * install behind symmetric NAT needs a TURN server with credentials, and
   * neither should require rebuilding the frontend to change.
   */
  | { t: 'ready'; connectionId: string; userId: string; iceServers?: unknown[] }
  | { t: 'ack'; id?: string; topic: string }
  | { t: 'error'; id?: string; code: ServerErrorCode; message: string }
  | { t: 'event'; event: unknown }
  | {
      t: 'signal';
      topic: string;
      kind: string;
      userId: string;
      connectionId: string;
      detail?: unknown;
    }
  | { t: 'presence'; workspaceId: string; users: unknown[] }
  /**
   * Who is in a huddle, as of now. Sent to everyone watching the channel — not
   * only to the participants — because the sidebar has to show that a huddle is
   * happening to somebody who has not joined it yet.
   */
  | {
      t: 'huddle';
      workspaceId: string;
      channelId: string;
      participants: unknown[];
    }
  /** One peer's introduction to another. Forwarded verbatim. */
  | {
      t: 'rtc';
      workspaceId: string;
      channelId: string;
      from: string;
      fromUserId: string;
      kind: string;
      payload: unknown;
    }
  /**
   * The caller's access to a workspace ended while they were connected. Sent
   * once, immediately before their subscriptions to it are dropped, so a client
   * can say why the board went quiet instead of appearing to have frozen.
   */
  | { t: 'revoked'; workspaceId: string }
  | { t: 'pong'; id?: string };

export function encode(frame: ServerFrame): string {
  return JSON.stringify(frame);
}

/* -------------------------------------------------------------------------- */
/*  Hosted mode: the first frame                                               */
/* -------------------------------------------------------------------------- */

/**
 * In hosted mode the socket lands on the edge, which never sees the session
 * cookie, so the first frame a client sends is its ticket. Not part of
 * `clientFrameSchema`: it is only valid once, before anything else, and a
 * server that accepted it later would be accepting a second identity mid-stream.
 */
export const authFrameSchema = z.object({
  t: z.literal('auth'),
  ticket: z.string().min(1).max(4096),
});

export type AuthFrame = z.infer<typeof authFrameSchema>;
