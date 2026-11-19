import { and, documents, eq, isNull } from '@stoop/db';
import { errors } from '@stoop/shared';
import { z } from 'zod';

import type { WorkspaceContext } from '../context.js';
import { router, workspaceProcedure } from '../trpc.js';

const uuid = z.string().uuid();

/**
 * Tickets for the hosted edge: the live-updates socket and the document rooms.
 *
 * On self-host the socket is this server's own, and it reads the session
 * cookie on upgrade. On hosted Stoop the socket is a Cloudflare Worker on
 * another host, which never sees that cookie, so the browser asks here for a
 * short ticket and sends it as the socket's first frame (or as the document
 * provider's token). The Worker checks the signature with the public key and
 * never calls back to learn who you are.
 *
 * Mutations, so nothing ever caches one. Human sessions only: the ticket
 * carries the sign-in session (`sid`) so the edge can re-check it is still
 * signed in, and an API token has no such session.
 */
function sessionFor(ctx: WorkspaceContext): string {
  if (ctx.actor.kind !== 'human' || !ctx.session.sessionId) {
    throw errors.forbidden('open a live connection without signing in');
  }
  return ctx.session.sessionId;
}

function issuerFor(ctx: WorkspaceContext) {
  if (!ctx.tickets) {
    throw errors.conflict(
      'This install serves live updates itself, so there is no ticket to issue.',
    );
  }
  return ctx.tickets;
}

export const realtimeRouter = router({
  /** For `wss://<edge>/realtime?ws=<workspace>`, sent as `{ t: 'auth', ticket }`. */
  ticket: workspaceProcedure
    .meta({ permission: 'workspace:read' })
    .input(z.object({ workspaceId: uuid.optional() }))
    .mutation(async ({ ctx }) => {
      const sid = sessionFor(ctx);
      return issuerFor(ctx).issue(
        {
          aud: 'realtime',
          uid: ctx.actor.userId,
          sid,
          ws: ctx.workspace.id,
        },
        { db: ctx.db },
      );
    }),

  /**
   * For one document's room. `document:read`, the same rule the in-process
   * collaboration server applies on self-host; saving still needs
   * `document:update`, checked when the edge saves as this person.
   */
  collabTicket: workspaceProcedure
    .meta({ permission: 'document:read' })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      const sid = sessionFor(ctx);
      const issuer = issuerFor(ctx);

      const [found] = await ctx.db
        .select({ id: documents.id })
        .from(documents)
        .where(
          and(
            eq(documents.id, input.id),
            eq(documents.workspaceId, ctx.workspace.id),
            isNull(documents.deletedAt),
          ),
        )
        .limit(1);
      if (!found) throw errors.notFound('document');

      return issuer.issue(
        {
          aud: 'collab',
          uid: ctx.actor.userId,
          sid,
          ws: ctx.workspace.id,
          doc: found.id,
        },
        { db: ctx.db },
      );
    }),
});
