import { and, eq, isNull, users } from '@sprintwire/db';
import { errors } from '@sprintwire/shared';
import { z } from 'zod';

import { protectedProcedure, router } from '../trpc.js';

/**
 * The person signed in, and the handful of things they may change about
 * themselves.
 *
 * Deliberately not part of `workspace`: a name and a picture belong to the
 * account, not to one of its memberships. Somebody in three workspaces has one
 * face in all three, and a per-workspace profile would be three places to keep
 * it up to date and three answers to "who is that".
 *
 * Unscoped for the same reason `workspace.bySlug` is: it runs before a
 * workspace is resolved, and every statement is keyed to `ctx.actor.userId`,
 * so there is no row here that is not the caller's own.
 */

const unscoped = {
  reason:
    'Acts on the signed-in account itself rather than on anything inside a workspace. Every read and write is keyed to ctx.actor.userId, so a caller can only ever see or change their own row.',
};

export const userRouter = router({
  me: protectedProcedure
    .meta({
      ai: {
        expose: true,
        description: 'The signed-in person: their name, display name, picture and timezone.',
        mutation: false,
        risk: 'low',
      },
      unscoped,
    })
    .query(async ({ ctx }) => {
      const [found] = await ctx.db
        .select({
          id: users.id,
          name: users.name,
          email: users.email,
          displayName: users.displayName,
          image: users.image,
          timezone: users.timezone,
        })
        .from(users)
        .where(and(eq(users.id, ctx.actor.userId), isNull(users.deletedAt)))
        .limit(1);

      if (!found) throw errors.notFound('account');
      return found;
    }),

  updateProfile: protectedProcedure
    .meta({
      ai: {
        expose: false,
        description: 'Change your own name, display name, picture or timezone.',
        mutation: true,
        risk: 'low',
      },
      unscoped,
    })
    .input(
      z.object({
        name: z.string().trim().min(1).max(200).optional(),
        /**
         * What colleagues see when it is set. Nullable on purpose: clearing it
         * falls back to the account name rather than leaving an empty label.
         */
        displayName: z.string().trim().max(200).nullable().optional(),
        /** A path this server serves, not an arbitrary URL — see `attachment.imageUpload`. */
        image: z.string().max(2048).nullable().optional(),
        timezone: z.string().trim().max(64).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const [updated] = await ctx.db
        .update(users)
        .set({
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.displayName === undefined ? {} : { displayName: input.displayName }),
          ...(input.image === undefined ? {} : { image: input.image }),
          ...(input.timezone === undefined ? {} : { timezone: input.timezone }),
          updatedAt: new Date(),
        })
        .where(eq(users.id, ctx.actor.userId))
        .returning({
          id: users.id,
          name: users.name,
          displayName: users.displayName,
          image: users.image,
          timezone: users.timezone,
        });

      if (!updated) throw errors.notFound('account');
      return updated;
    }),
});
