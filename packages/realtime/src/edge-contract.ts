/**
 * The contract between the app and the edge, in hosted mode.
 *
 * Two services, deployed separately, calling each other: the app (Vercel) and
 * the edge (a Cloudflare Worker holding the sockets). Every request between
 * them is signed (`internal-auth.ts`) and every body is one of the shapes
 * below, parsed on arrival by whichever side receives it. Keeping both
 * directions in one file is what stops the two deployments drifting apart:
 * changing a shape here breaks the build of both.
 *
 * The edge never touches the database. Anything that needs a permission check
 * or a row is a call back to the app, which runs it through the same procedure
 * layer as everything else — the choke point holds in hosted mode too.
 */

import { z } from 'zod';

/* -------------------------------------------------------------------------- */
/*  Paths                                                                      */
/* -------------------------------------------------------------------------- */

/** Served by the edge. */
export const EDGE_PATHS = {
  realtime: '/realtime',
  collab: '/collab',
  publish: '/internal/publish',
  tickerPoke: '/internal/ticker',
  health: '/health',
} as const;

/** Served by the app, under its `/api` prefix. */
export const APP_INTERNAL_PATHS = {
  authorize: '/api/internal/realtime/authorize',
  collabLoad: '/api/internal/collab/load',
  collabSave: '/api/internal/collab/save',
  tick: '/api/internal/tick',
  keepAwake: '/api/internal/keep-awake',
} as const;

const uuid = z.string().uuid();

/** Who the edge is asking on behalf of: the claims from a verified ticket. */
const principal = z.object({
  uid: z.string().min(1).max(128),
  sid: z.string().min(1).max(256),
  ws: uuid,
});

/* -------------------------------------------------------------------------- */
/*  App → edge                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Committed events. Each one is re-validated against its own topic by
 * `readEvent` on arrival, so this schema only checks the outer shape.
 */
export const publishBodySchema = z.object({
  events: z.array(z.unknown()).min(1).max(200),
});

/** Ask the ticker to wake no later than `at` — a Send-later just got scheduled sooner. */
export const tickerPokeSchema = z.object({
  at: z.string().datetime(),
});

/* -------------------------------------------------------------------------- */
/*  Edge → app                                                                 */
/* -------------------------------------------------------------------------- */

/** May this user watch this channel? Answered by `channel.byId` as that user. */
export const authorizeRequestSchema = principal.extend({
  channelId: uuid,
});
export const authorizeResponseSchema = z.object({
  allowed: z.boolean(),
});

/** Load a document's Yjs state as that user. `state` is base64, or null for a new document. */
export const collabLoadRequestSchema = principal.extend({
  doc: uuid,
});
export const collabLoadResponseSchema = z.object({
  state: z.string().nullable(),
});

/**
 * Save a document's Yjs state as the last person who edited it.
 *
 * No plaintext: the app derives the searchable text from the state itself.
 * Accepting it from the edge would let the search index disagree with the
 * document it claims to describe.
 */
export const collabSaveRequestSchema = principal.extend({
  doc: uuid,
  state: z.string().min(1),
});

/** One scheduler pass. `nextDueAt` lets the ticker sleep exactly as long as it can. */
export const tickResponseSchema = z.object({
  nextDueAt: z.string().datetime().nullable(),
  /** Work left over because the pass hit its deadline: come straight back. */
  more: z.boolean().default(false),
});

export type AuthorizeRequest = z.infer<typeof authorizeRequestSchema>;
export type CollabLoadRequest = z.infer<typeof collabLoadRequestSchema>;
export type CollabSaveRequest = z.infer<typeof collabSaveRequestSchema>;
export type TickResponse = z.infer<typeof tickResponseSchema>;
