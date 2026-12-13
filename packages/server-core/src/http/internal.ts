import { type Context, appRouter, createCallerFactory } from '@stoop/api';
import { resolveTicketPrincipal } from '@stoop/auth';
import {
  APP_INTERNAL_PATHS,
  SIGNATURE_HEADER,
  authorizeRequestSchema,
  base64UrlDecode,
  base64UrlEncode,
  collabLoadRequestSchema,
  collabSaveRequestSchema,
  verifyInternalRequest,
} from '@stoop/realtime';
import { AppError } from '@stoop/shared';
import * as Y from 'yjs';
import { z } from 'zod';

import type { Clock } from '../clock.js';
import { extractText } from '../collab-text.js';
import type { Services } from '../services.js';
import { type RouteHandler, json } from './respond.js';

/**
 * The endpoints the hosted edge calls back on (`APP_INTERNAL_PATHS`).
 *
 * Each request is signed with `EDGE_INTERNAL_KEY` over its method, path and
 * exact body (`@stoop/realtime/internal-auth`), checked here before anything
 * is parsed. Then the person the edge names (from a ticket it verified) is
 * re-checked: the account exists and that sign-in session has not ended. Only
 * then does anything run, and it runs as that person, through the procedure
 * layer like every other request.
 */

type Verified<T> = { ok: true; body: T } | { ok: false; response: Response };

async function verified<S extends z.ZodTypeAny>(
  services: Services,
  request: Request,
  path: string,
  schema: S,
): Promise<Verified<z.infer<S>>> {
  const secret = services.edgeKey;
  if (!secret) return { ok: false, response: json(404, { error: 'Not found.' }) };

  const body = await request.text();
  const signed = await verifyInternalRequest(secret, request.headers.get(SIGNATURE_HEADER), {
    method: request.method,
    path,
    body,
  });
  if (!signed) return { ok: false, response: json(401, { error: 'Unsigned.' }) };

  let parsed: unknown;
  try {
    parsed = body ? JSON.parse(body) : {};
  } catch {
    return { ok: false, response: json(400, { error: 'Not JSON.' }) };
  }
  const result = schema.safeParse(parsed);
  if (!result.success) return { ok: false, response: json(400, { error: 'Malformed.' }) };
  return { ok: true, body: result.data };
}

/** A procedure caller as the person a ticket named, or null if they are not signed in. */
async function callerFor(services: Services, principal: { uid: string; sid: string }) {
  const resolved = await resolveTicketPrincipal(services.db, principal);
  if (!resolved) return null;
  const context: Context = {
    db: services.db,
    session: resolved.session,
    actor: resolved.actor,
    request: {},
    ...(services.bus ? { bus: services.bus } : {}),
  };
  return createCallerFactory(appRouter)(context);
}

/**
 * The code a procedure failed with. A caller rethrows the procedure's
 * `AppError` as a `TRPCError` carrying the same code name, so both are read;
 * by name, because this package does not load tRPC itself.
 */
function failureCode(error: unknown): string | undefined {
  if (error instanceof AppError) return error.code;
  if (error instanceof Error && error.name === 'TRPCError' && 'code' in error) {
    return String(error.code);
  }
  return undefined;
}

const notFound = (error: unknown) => failureCode(error) === 'NOT_FOUND';

/** `POST /api/internal/realtime/authorize`: may this person watch this channel? */
export function edgeAuthorizeRoute(services: Services): RouteHandler {
  return async (request, { log }) => {
    const input = await verified(
      services,
      request,
      APP_INTERNAL_PATHS.authorize,
      authorizeRequestSchema,
    );
    if (!input.ok) return input.response;

    const caller = await callerFor(services, input.body);
    if (!caller) return json(200, { allowed: false });

    try {
      await caller.channel.byId({ workspaceId: input.body.ws, id: input.body.channelId });
      return json(200, { allowed: true });
    } catch (error) {
      // Invisible is the answer "no". Anything else is a failure the edge must
      // not cache as a decision, so it fails closed and asks again.
      if (notFound(error)) return json(200, { allowed: false });
      log.error({ err: error }, 'edge authorize failed');
      return json(500, { error: 'Could not decide.' });
    }
  };
}

/** `POST /api/internal/collab/load`: the stored state of a document, for its room. */
export function edgeCollabLoadRoute(services: Services): RouteHandler {
  return async (request, { log }) => {
    const input = await verified(
      services,
      request,
      APP_INTERNAL_PATHS.collabLoad,
      collabLoadRequestSchema,
    );
    if (!input.ok) return input.response;

    const caller = await callerFor(services, input.body);
    if (!caller) return json(403, { error: 'Not signed in.' });

    try {
      const stored = await caller.document.loadState({
        workspaceId: input.body.ws,
        id: input.body.doc,
      });
      return json(200, {
        state: stored.state ? base64UrlEncode(new Uint8Array(stored.state)) : null,
      });
    } catch (error) {
      if (notFound(error)) return json(404, { error: 'No such document.' });
      log.error({ err: error }, 'edge collab load failed');
      return json(500, { error: 'Could not load.' });
    }
  };
}

/**
 * `POST /api/internal/collab/save`: a room's merged state, saved as the last
 * person who edited it. The text mirror is derived here from the state, as
 * the self-hosted collaboration server does, so search reads the same words
 * on either.
 */
export function edgeCollabSaveRoute(services: Services): RouteHandler {
  return async (request, { log }) => {
    const input = await verified(
      services,
      request,
      APP_INTERNAL_PATHS.collabSave,
      collabSaveRequestSchema,
    );
    if (!input.ok) return input.response;

    const caller = await callerFor(services, input.body);
    if (!caller) return json(403, { error: 'Not signed in.' });

    let state: Uint8Array;
    const doc = new Y.Doc();
    try {
      state = base64UrlDecode(input.body.state);
      Y.applyUpdate(doc, state);
    } catch {
      return json(400, { error: 'Not a document state.' });
    }

    try {
      await caller.document.saveState({
        workspaceId: input.body.ws,
        id: input.body.doc,
        state,
        plaintext: extractText(doc),
      });
      return json(200, {});
    } catch (error) {
      if (notFound(error)) return json(404, { error: 'No such document.' });
      if (failureCode(error) === 'FORBIDDEN') {
        return json(403, { error: 'Not allowed to change this document.' });
      }
      log.error({ err: error }, 'edge collab save failed');
      return json(500, { error: 'Could not save.' });
    } finally {
      doc.destroy();
    }
  };
}

/**
 * `POST /api/internal/keep-awake`: one small real query, so the hosted database
 * counts as in use. A free Supabase project pauses after a week without activity
 * (Stoop's did on 30 November); the edge's daily cron calls this. It reads one
 * row of one table and returns no data.
 */
export function edgeKeepAwakeRoute(services: Services): RouteHandler {
  return async (request, { log }) => {
    const input = await verified(
      services,
      request,
      APP_INTERNAL_PATHS.keepAwake,
      z.object({}).passthrough(),
    );
    if (!input.ok) return input.response;
    try {
      await services.db.$client`select 1 as awake from users limit 1`;
      return json(200, { ok: true });
    } catch (error) {
      log.error({ err: error }, 'the keep-awake query failed');
      return json(500, { error: 'The query failed.' });
    }
  };
}

/** `POST /api/internal/tick`: one pass of every due job; when to come back. */
export function edgeTickRoute(services: Services, clock: Clock): RouteHandler {
  return async (request, { log }) => {
    const input = await verified(
      services,
      request,
      APP_INTERNAL_PATHS.tick,
      z.object({}).passthrough(),
    );
    if (!input.ok) return input.response;
    try {
      return json(200, await clock.tick(new Date()));
    } catch (error) {
      log.error({ err: error }, 'the hosted job clock failed');
      return json(500, { error: 'The pass failed.' });
    }
  };
}
