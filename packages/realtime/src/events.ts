/**
 * What travels between processes, and where it travels.
 *
 * Two things live here and nothing else does: the shape of a realtime event,
 * and the names of the channels events are published on. Both are shared by the
 * publisher (the procedure layer), the fan-out (Valkey), and every consumer (the
 * WebSocket gateway, and later the job runner and the AI runtime) — so they are
 * defined once, in a package none of those depend on each other through.
 *
 * ## Every topic names a workspace, first
 *
 * A channel is `sw:1:<workspaceId>:<scope>[:<id>]`. The workspace is not
 * decoration and it is not second: it is what lets the gateway decide whether a
 * socket may receive a message by looking at the channel alone, without
 * consulting the payload or the database. A topic that did not carry it would
 * make every delivery a question that needs an answer from somewhere else, and
 * "somewhere else" is where tenancy bugs live.
 *
 * This is the same discipline as `withWorkspaceScope` in `@sprintwire/db`:
 * scope is structural, not remembered.
 *
 * ## Why the version is in the channel name
 *
 * During a rolling upgrade two versions of the app are subscribed to the same
 * Valkey. If the envelope changes shape, an old process reading a new message
 * is a crash loop in the half of the fleet that is still healthy. Putting the
 * version in the channel means the two simply do not see each other: the old
 * process keeps serving the clients it already has, and its topics drain as
 * those clients reconnect to the new one. Bumping this constant is therefore a
 * deliberate act with a real cost — a brief window where the two halves do not
 * share events — and not a formality.
 */

import { z } from 'zod';

/**
 * What an event type may look like: two segments, letters only, e.g.
 * `workItem.moved`. Shared by the envelope schema and by `createEvent`, so the
 * rule cannot be enforced in one place and not the other.
 */
const EVENT_TYPE_PATTERN = /^[a-zA-Z]+\.[a-zA-Z]+$/;

/** Envelope and channel-name version. See the note above before changing it. */
export const REALTIME_VERSION = 1;

const PREFIX = `sw:${REALTIME_VERSION}`;

/* -------------------------------------------------------------------------- */
/*  Topics                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * What a topic is *about*.
 *
 * `workspace` is the coarse firehose — anything workspace-wide that has no
 * better home. Prefer a narrower scope: a socket watching one board should not
 * wake for every notification in the workspace, and a topic nobody has narrowed
 * is a topic that will eventually carry everything.
 */
export const TOPIC_SCOPES = [
  'workspace',
  'project',
  'workItem',
  'document',
  /** One person's own stream: notifications, inbox, assignments. */
  'user',
  /**
   * One channel's conversation.
   *
   * The only scope whose authorization is not answered by workspace membership.
   * A private channel sits *inside* the workspace boundary, so row-level
   * security — which scopes to the workspace — cannot decide it, and neither
   * can the gateway's verified-membership set. See `mayWatch`.
   */
  'channel',
  /**
   * Membership changes. The gateway watches this to drop sockets whose
   * authorization has been revoked — see the note in `parseTopic`.
   */
  'membership',
] as const;

export type TopicScope = (typeof TOPIC_SCOPES)[number];

/** Scopes that address one thing and therefore carry an id. */
const SCOPES_WITH_ID: ReadonlySet<TopicScope> = new Set<TopicScope>([
  'project',
  'workItem',
  'document',
  'user',
  'channel',
]);

/**
 * A channel name.
 *
 * Branded rather than a bare string, so a hand-assembled channel cannot be
 * passed where a topic is expected. The bus subscribes to what it is given; if
 * that could be any string, one missing prefix is a subscription that silently
 * receives nothing, which looks exactly like "realtime is broken" and is
 * miserable to find.
 */
export type Topic = string & { readonly __topic: unique symbol };

function topic(workspaceId: string, scope: TopicScope, id?: string): Topic {
  return (
    id === undefined
      ? `${PREFIX}:${workspaceId}:${scope}`
      : `${PREFIX}:${workspaceId}:${scope}:${id}`
  ) as Topic;
}

/**
 * The only supported way to name a channel.
 *
 * Deliberately not string templates at the call sites: a typo in one produces a
 * publisher and a subscriber that agree with nobody, and no test that does not
 * exercise both halves together can see it.
 */
export const topics = {
  workspace: (workspaceId: string): Topic => topic(workspaceId, 'workspace'),
  project: (workspaceId: string, projectId: string): Topic =>
    topic(workspaceId, 'project', projectId),
  workItem: (workspaceId: string, workItemId: string): Topic =>
    topic(workspaceId, 'workItem', workItemId),
  document: (workspaceId: string, documentId: string): Topic =>
    topic(workspaceId, 'document', documentId),
  user: (workspaceId: string, userId: string): Topic => topic(workspaceId, 'user', userId),
  channel: (workspaceId: string, channelId: string): Topic =>
    topic(workspaceId, 'channel', channelId),
  membership: (workspaceId: string): Topic => topic(workspaceId, 'membership'),
} as const;

export interface ParsedTopic {
  workspaceId: string;
  scope: TopicScope;
  /** Present exactly for the scopes that address one thing. */
  id?: string;
}

/**
 * Read a channel name back into its parts.
 *
 * The gateway's authorization is a comparison against `workspaceId` — a socket
 * may receive a topic when it holds a verified membership in the workspace that
 * topic names, and never otherwise. That check is the reason this function
 * exists, so it is strict: an unparseable channel returns `null` and the caller
 * drops the message rather than guessing. Valkey is shared infrastructure, and
 * anything that can reach it can publish; a parser that shrugged at a malformed
 * channel would be the one place where a message with no provable tenant gets
 * delivered anyway.
 */
export function parseTopic(channel: string): ParsedTopic | null {
  const parts = channel.split(':');
  // `sw`, version, workspace, scope, and optionally one id.
  if (parts.length < 4 || parts.length > 5) return null;

  const [namespace, version, workspaceId, scope, id] = parts;
  if (namespace !== 'sw' || version !== String(REALTIME_VERSION)) return null;
  if (!workspaceId || !scope) return null;
  if (!isTopicScope(scope)) return null;

  const wantsId = SCOPES_WITH_ID.has(scope);
  if (wantsId !== (id !== undefined) || (wantsId && !id)) return null;

  return wantsId ? { workspaceId, scope, id: id as string } : { workspaceId, scope };
}

function isTopicScope(value: string): value is TopicScope {
  return (TOPIC_SCOPES as readonly string[]).includes(value);
}

/* -------------------------------------------------------------------------- */
/*  Envelope                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * A change, as it crosses a process boundary.
 *
 * Parsed on receipt rather than trusted. The publisher is our own procedure
 * layer today, but the transport is a shared Valkey and the consumer is about to
 * be a socket fan-out — the point where an unchecked assumption becomes
 * everybody's problem. Parsing costs microseconds and removes the whole class.
 */
export const realtimeEventSchema = z.object({
  v: z.literal(REALTIME_VERSION),

  /**
   * Unique per event. Clients de-duplicate on it, because a socket that
   * reconnects mid-publish can legitimately be handed the same event twice.
   */
  id: z.string().min(1).max(64),

  /**
   * The workspace's monotonic write counter at the moment this change
   * committed.
   *
   * This is the fence that makes "never a stale read after your own write"
   * true. A client tracks the highest `seq` it has applied; an event at or
   * below that is its own echo and is dropped, and a query result that observed
   * a lower one is stale and is refetched rather than rendered. The counter is
   * bumped in the same transaction as the write, so ordering here is commit
   * ordering — see the choke point.
   */
  seq: z.number().int().nonnegative(),

  workspaceId: z.string().min(1),

  /** The channel this was published on. Checked against it on receipt. */
  topic: z.string().min(1),

  /** Dotted, entity-first: `workItem.moved`, `document.updated`. */
  type: z
    .string()
    .min(1)
    .max(64)
    .regex(EVENT_TYPE_PATTERN, 'an event type looks like `workItem.moved`'),

  /**
   * Who caused it.
   *
   * Optional because a change can come from a job or a scheduled agent with no
   * person behind it. When present, a client suppresses the echo of its own
   * action — the optimistic update already drew it, and re-applying it makes a
   * card the user just dragged visibly settle twice.
   */
  actorId: z.string().min(1).optional(),

  /**
   * What caused this change, when it was not a person acting directly.
   *
   * Absent for a human at a keyboard. Present for the assistant, Claude over
   * MCP, a scheduled agent, or an automation rule — and the last of those is
   * why this field exists: the automation engine ignores anything an automation
   * caused, which is what makes a rule that reacts to its own writes impossible
   * rather than merely bounded by a depth counter.
   *
   * Optional, so adding it does not bump `REALTIME_VERSION`. An older process
   * parsing a newer event drops the key it does not know about, and a newer one
   * parsing an older event sees it absent — which is exactly the "no automation
   * caused this" answer. Neither half of a rolling upgrade misreads the other,
   * so the cost the version note describes is not incurred.
   */
  actorOrigin: z.enum(['assistant', 'mcp', 'scheduled', 'automation']).optional(),

  at: z.string().datetime(),

  /**
   * Deliberately opaque here.
   *
   * Payload shapes belong to the routers that emit them, and putting them in
   * this package would make every event type a reason to touch the transport.
   * The gateway forwards payloads it does not understand, which is what lets a
   * new event ship without a gateway release.
   */
  payload: z.unknown(),
});

export type RealtimeEvent<TPayload = unknown> = Omit<
  z.infer<typeof realtimeEventSchema>,
  'payload'
> & { payload: TPayload };

export interface NewRealtimeEvent<TPayload = unknown> {
  seq: number;
  workspaceId: string;
  topic: Topic;
  type: string;
  payload: TPayload;
  actorId?: string;
  actorOrigin?: 'assistant' | 'mcp' | 'scheduled' | 'automation';
  /** Overridable so tests can pin one; defaults to now. */
  at?: Date;
  /** Overridable so tests can pin one; defaults to a random id. */
  id?: string;
}

/**
 * Build an envelope, filling in what the caller should not have to think about.
 *
 * Also the one place that checks the topic and the workspace agree. They can
 * only disagree by mistake, but the mistake is publishing one tenant's change on
 * another tenant's channel, and the gateway authorizes by channel — so it would
 * be delivered. Cheap check, catastrophic omission.
 */
export function createEvent<TPayload>(input: NewRealtimeEvent<TPayload>): RealtimeEvent<TPayload> {
  const parsed = parseTopic(input.topic);
  if (!parsed) {
    throw new Error(`realtime: "${input.topic}" is not a topic. Build one with \`topics.*\`.`);
  }
  if (parsed.workspaceId !== input.workspaceId) {
    throw new Error(
      `realtime: refusing to publish a change in workspace ${input.workspaceId} on a topic belonging to ${parsed.workspaceId}.`,
    );
  }
  // The envelope's own rule, enforced here rather than only on the way in.
  // `readEvent` rejects a malformed type by returning null, `publish` treats
  // null as nothing to deliver, and `publishAll` swallows failures on purpose —
  // so without this check a mistyped event type is dropped three times in
  // silence and presents as "realtime is broken" with nothing in any log.
  if (!EVENT_TYPE_PATTERN.test(input.type)) {
    throw new Error(
      `realtime: "${input.type}" is not an event type. They look like \`workItem.moved\` — two segments, letters only.`,
    );
  }

  return {
    v: REALTIME_VERSION,
    id: input.id ?? crypto.randomUUID(),
    seq: input.seq,
    workspaceId: input.workspaceId,
    topic: input.topic,
    type: input.type,
    ...(input.actorId ? { actorId: input.actorId } : {}),
    ...(input.actorOrigin ? { actorOrigin: input.actorOrigin } : {}),
    at: (input.at ?? new Date()).toISOString(),
    payload: input.payload,
  };
}

/**
 * Parse a message that arrived on `channel`.
 *
 * Returns `null` for anything that is not a well-formed event for that exact
 * channel — including a valid event that names a *different* topic, which is
 * the shape a cross-tenant delivery would take. The caller drops it; there is
 * no repair worth attempting on a message we cannot attribute.
 */
export function readEvent(channel: string, raw: string): RealtimeEvent | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }

  const parsed = realtimeEventSchema.safeParse(json);
  if (!parsed.success) return null;
  if (parsed.data.topic !== channel) return null;

  const scope = parseTopic(channel);
  if (!scope || scope.workspaceId !== parsed.data.workspaceId) return null;

  return parsed.data;
}
