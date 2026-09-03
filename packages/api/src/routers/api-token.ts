import { API_TOKEN_SUMMARY_COLUMNS, createApiToken } from '@sprintwire/auth';
import { and, apiTokens, desc, eq, isNull } from '@sprintwire/db';
import { errors } from '@sprintwire/shared';
import { z } from 'zod';

import { router, workspaceProcedure } from '../trpc.js';

/**
 * Personal API tokens — the credential the stdio MCP transport uses
 * (PROJECT.md §8).
 *
 * Until this existed the token could be minted only from a script, which meant
 * the MCP server could not be configured by anybody using the product. The
 * permission and the table had been there since Phase 1; the way in had not.
 *
 * No `ai` block on any of these. `api_token:manage` is in `AGENT_DENIED`, so an
 * agent is refused it whoever it acts for — which is the point: a token is a
 * credential that outlives the session, and an agent that could mint one could
 * grant itself a way back in after the conversation ended.
 *
 * The plaintext is returned exactly once, by `create`. `API_TOKEN_SUMMARY_COLUMNS`
 * has no `tokenHash` in it, so no read path can reconstruct one even by
 * accident.
 */

const uuid = z.string().uuid();

export const apiTokenRouter = router({
  list: workspaceProcedure
    .meta({ permission: 'api_token:manage' })
    .input(z.object({ workspaceId: uuid.optional(), includeRevoked: z.boolean().default(false) }))
    .query(async ({ ctx, input }) => {
      const where = [
        eq(apiTokens.workspaceId, ctx.workspace.id),
        // Your own tokens, not the workspace's. `api_token:manage` says you may
        // hold tokens, not that you may enumerate a colleague's — and a list of
        // somebody else's credentials is a list of what to go looking for.
        eq(apiTokens.userId, ctx.actor.userId),
      ];

      const rows = await ctx.db
        .select(API_TOKEN_SUMMARY_COLUMNS)
        .from(apiTokens)
        .where(and(...where))
        .orderBy(desc(apiTokens.createdAt));

      return input.includeRevoked ? rows : rows.filter((row) => !row.revokedAt);
    }),

  create: workspaceProcedure
    .meta({ permission: 'api_token:manage' })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        name: z.string().trim().min(1).max(120),
        /** Absent means it never expires, which is what a desktop client wants. */
        expiresAt: z.coerce.date().nullish(),
        /**
         * A ceiling on top of the caller's role, never a widening of it. A token
         * marked `guest` acting for an admin is a guest.
         */
        maxRole: z.enum(['owner', 'admin', 'member', 'guest']).nullish(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const created = await createApiToken(ctx.db, {
        workspaceId: ctx.workspace.id,
        // Always the caller. A procedure that took a user id would be a way to
        // mint a credential for somebody else, which is not a feature anybody
        // asked for and is a very good way to lose an account.
        userId: ctx.actor.userId,
        name: input.name,
        ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
        ...(input.maxRole !== undefined ? { maxRole: input.maxRole } : {}),
        createdById: ctx.actor.userId,
      });

      // The only time the plaintext leaves the server. The UI shows it once and
      // says so; there is no second chance and no read path that reconstructs it.
      return { token: created.token, record: created.record };
    }),

  revoke: workspaceProcedure
    .meta({ permission: 'api_token:manage' })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      // Written here rather than through `revokeApiToken`, which scopes to the
      // workspace but not to the owner. Listing is scoped to the caller, so
      // revoking has to be too — otherwise the only tokens somebody can revoke
      // are ones they cannot see.
      const [revoked] = await ctx.db
        .update(apiTokens)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(apiTokens.id, input.id),
            eq(apiTokens.workspaceId, ctx.workspace.id),
            eq(apiTokens.userId, ctx.actor.userId),
            isNull(apiTokens.revokedAt),
          ),
        )
        .returning(API_TOKEN_SUMMARY_COLUMNS);

      // Already revoked and never existed are the same answer, so an id cannot
      // be confirmed by probing.
      if (!revoked) throw errors.notFound('API token');
      return revoked;
    }),
});
