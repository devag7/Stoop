import { and, asc, channelBookmarks, count, eq, max } from '@sprintwire/db';
import { errors } from '@sprintwire/shared';
import { z } from 'zod';

import { readVisibleChannel } from '../lib/channel-access.js';
import { router, workspaceProcedure } from '../trpc.js';

/**
 * The links a channel keeps at hand.
 *
 * Not a pinned message. A pin says "read this thing somebody said" and lives in
 * the conversation; a bookmark says "this is where the thing lives" and is not
 * part of it — it survives the message that introduced it being deleted, and it
 * does not push anything off a list of pins.
 *
 * ## The URL is never fetched
 *
 * Stored exactly as given and rendered as a link. A server that resolved one —
 * for a title, a favicon, a preview — would be making a request to an arbitrary
 * address from inside the network on a user's say-so, which is the same SSRF
 * surface that makes `call_webhook` a refusal in the automation router. The
 * scheme allowlist below is the other half: a `javascript:` bookmark is a
 * stored cross-site scripting payload with a friendly name on it.
 */

const uuid = z.string().uuid();

/**
 * What a bookmark may point at.
 *
 * `http` and `https` and nothing else. `javascript:` and `data:` are script
 * execution in the reader's session; `file:` is a link that means something
 * different on every machine that opens it.
 */
const url = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine(
    (value) => {
      try {
        const parsed = new URL(value);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'A bookmark has to be a full http:// or https:// address.' },
  );

const BOOKMARK_COLUMNS = {
  id: channelBookmarks.id,
  channelId: channelBookmarks.channelId,
  title: channelBookmarks.title,
  url: channelBookmarks.url,
  emoji: channelBookmarks.emoji,
  sortOrder: channelBookmarks.sortOrder,
  createdById: channelBookmarks.createdById,
} as const;

/** Beyond this the bar wraps onto a second line and stops being a bar. */
const MAX_PER_CHANNEL = 20;

export const bookmarkRouter = router({
  list: workspaceProcedure
    .meta({
      permission: 'channel:read',
      ai: {
        expose: true,
        description:
          'List a channel’s bookmarked links — the runbook, the dashboard, the design file. Reading one requires being able to see the channel.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), channelId: uuid }))
    .query(async ({ ctx, input }) => {
      // Visibility first, always. Taking the channel id straight into the query
      // would let a member of the workspace read the bookmarks of a private
      // channel they are not in — the policy scopes to the tenant and would
      // allow it.
      await readVisibleChannel(ctx, input.channelId);

      const rows = await ctx.db
        .select(BOOKMARK_COLUMNS)
        .from(channelBookmarks)
        .where(
          and(
            eq(channelBookmarks.workspaceId, ctx.workspace.id),
            eq(channelBookmarks.channelId, input.channelId),
          ),
        )
        .orderBy(asc(channelBookmarks.sortOrder), asc(channelBookmarks.createdAt));

      return { bookmarks: rows };
    }),

  add: workspaceProcedure
    .meta({
      permission: 'channel:read',
      ai: {
        expose: true,
        description:
          'Add a link to a channel’s bookmark bar. Only http and https addresses are accepted, and the server never fetches the URL.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        channelId: uuid,
        title: z.string().trim().min(1).max(80),
        url,
        emoji: z.string().trim().max(16).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await readVisibleChannel(ctx, input.channelId);

      // One query for both facts: where to put this one, and whether there is
      // room for it. Two round trips to learn two numbers about the same twenty
      // rows is a round trip nobody needs.
      const [existing] = await ctx.db
        .select({ highest: max(channelBookmarks.sortOrder), total: count() })
        .from(channelBookmarks)
        .where(eq(channelBookmarks.channelId, input.channelId));

      if ((existing?.total ?? 0) >= MAX_PER_CHANNEL) {
        throw errors.conflict(`A channel keeps at most ${MAX_PER_CHANNEL} bookmarks.`);
      }

      const [created] = await ctx.db
        .insert(channelBookmarks)
        .values({
          workspaceId: ctx.workspace.id,
          channelId: input.channelId,
          title: input.title,
          url: input.url,
          ...(input.emoji ? { emoji: input.emoji } : {}),
          sortOrder: (existing?.highest ?? 0) + 1,
          createdById: ctx.actor.userId,
        })
        .returning(BOOKMARK_COLUMNS);

      if (!created) throw errors.internal('the bookmark insert returned no row');
      return created;
    }),

  update: workspaceProcedure
    .meta({
      permission: 'channel:read',
      ai: {
        expose: true,
        description: 'Rename a channel bookmark, change where it points, or reorder it.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        title: z.string().trim().min(1).max(80).optional(),
        url: url.optional(),
        emoji: z.string().trim().max(16).nullable().optional(),
        sortOrder: z.number().int().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const bookmark = await readOwnChannelBookmark(ctx, input.id);

      const { id: _id, workspaceId: _scope, ...changes } = input;
      const set = Object.fromEntries(
        Object.entries(changes).filter(([, value]) => value !== undefined),
      );
      if (Object.keys(set).length === 0) throw errors.invalid('Name something to change.');

      const [updated] = await ctx.db
        .update(channelBookmarks)
        .set(set)
        .where(
          and(
            eq(channelBookmarks.id, bookmark.id),
            eq(channelBookmarks.workspaceId, ctx.workspace.id),
          ),
        )
        .returning(BOOKMARK_COLUMNS);

      if (!updated) throw errors.notFound('bookmark');
      return updated;
    }),

  remove: workspaceProcedure
    .meta({
      permission: 'channel:read',
      ai: {
        expose: true,
        description: 'Remove a link from a channel’s bookmark bar.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      const bookmark = await readOwnChannelBookmark(ctx, input.id);

      await ctx.db
        .delete(channelBookmarks)
        .where(
          and(
            eq(channelBookmarks.id, bookmark.id),
            eq(channelBookmarks.workspaceId, ctx.workspace.id),
          ),
        );

      return { id: input.id };
    }),
});

/**
 * Read a bookmark, having proved the caller can see the channel it is on.
 *
 * Two steps rather than one join, because the visibility rule belongs to
 * `channel-access.ts` and copying its predicate here would be the second copy
 * that stops matching the first.
 */
async function readOwnChannelBookmark(
  ctx: Parameters<typeof readVisibleChannel>[0],
  id: string,
): Promise<{ id: string; channelId: string }> {
  const [bookmark] = await ctx.db
    .select({ id: channelBookmarks.id, channelId: channelBookmarks.channelId })
    .from(channelBookmarks)
    .where(and(eq(channelBookmarks.id, id), eq(channelBookmarks.workspaceId, ctx.workspace.id)))
    .limit(1);

  if (!bookmark) throw errors.notFound('bookmark');
  await readVisibleChannel(ctx, bookmark.channelId);
  return bookmark;
}
