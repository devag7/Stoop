import {
  type SQL,
  and,
  asc,
  attachments,
  channelMembers,
  channels,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  messages,
  ne,
  or,
  projects,
  reactions,
  sql,
  states,
  teamMembers,
  threads,
  users,
  workItemAssignees,
  workItemMessageLinks,
  workItems,
} from '@sprintwire/db';
import { topics } from '@sprintwire/realtime';
import { LIMITS, agentCan, can, errors } from '@sprintwire/shared';
import { z } from 'zod';

import type { WorkspaceContext } from '../context.js';
import { type NotificationEntry, notify, recordActivity } from '../lib/activity.js';
import { assertCanPost, readVisibleChannel } from '../lib/channel-access.js';
import { insertWorkItem } from '../lib/work-item-create.js';
import { router, workspaceProcedure } from '../trpc.js';

/**
 * Messages — every utterance in the product.
 *
 * There is one of these tables, not one per surface. A chat message and what
 * another tracker would call a work item comment are the same row shape in the
 * same table, discriminated only by which thread they belong to. That is the
 * claim the product is built on, so the temptation to add a second, simpler
 * path for "just comments" is the thing to refuse.
 *
 * ## Every write resolves a thread first
 *
 * A message's only parent is a thread. Posting to a channel means posting to
 * the thread that channel owns; replying to a message means posting to the
 * thread that message roots, which is created on the first reply because most
 * messages never get one. `channelId` is denormalised onto the row so reading a
 * channel timeline never joins — it is the hot read in the product.
 *
 * ## Access is decided in one place
 *
 * Nothing here queries `channels` directly. `readVisibleChannel` answers who may
 * see a channel and `assertCanPost` answers who may speak in it, both in
 * `lib/channel-access.ts`, because a second copy of that rule is the copy that
 * does not get fixed.
 */

const uuid = z.string().uuid();

const mentionSchema = z.object({
  type: z.enum(['user', 'team', 'channel', 'work_item', 'document', 'everyone']),
  id: uuid.optional(),
  offset: z.number().int().nonnegative().optional(),
  length: z.number().int().nonnegative().optional(),
});

const messageColumns = {
  id: messages.id,
  threadId: messages.threadId,
  channelId: messages.channelId,
  kind: messages.kind,
  authorId: messages.authorId,
  body: messages.body,
  bodyRich: messages.bodyRich,
  mentions: messages.mentions,
  metadata: messages.metadata,
  editedAt: messages.editedAt,
  pinnedAt: messages.pinnedAt,
  replyCount: messages.replyCount,
  createdAt: messages.createdAt,
};

export const messageRouter = router({
  list: workspaceProcedure
    .meta({
      permission: 'channel:read',
      ai: {
        expose: true,
        description:
          'Read a conversation, newest first. Pass a channelId for its main timeline or a threadId for one reply thread. Use `before` with the oldest createdAt you have to page backwards.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(
      z
        .object({
          workspaceId: uuid.optional(),
          channelId: uuid.optional(),
          threadId: uuid.optional(),
          workItemId: uuid.optional(),
          /** The replies to one message. Empty until someone writes the first. */
          rootMessageId: uuid.optional(),
          before: z.coerce.date().optional(),
          limit: z.number().int().min(1).max(100).default(50),
        })
        // Exactly one source. Two would need a rule for which wins, and the
        // caller already knows which they meant.
        .refine(
          (value) =>
            [value.channelId, value.threadId, value.workItemId, value.rootMessageId].filter(Boolean)
              .length === 1,
          'pass exactly one of channelId, threadId, workItemId or rootMessageId',
        ),
    )
    .query(async ({ ctx, input }) => {
      // Reading a thread never creates one. A message with no replies has no
      // thread, and answering that with an empty list is the truth; creating one
      // so the read has something to return would write a row every time
      // somebody clicked Reply and changed their mind.
      if (input.rootMessageId) {
        const existing = await existingReplyThread(ctx, input.rootMessageId);
        if (!existing)
          return { threadId: null, messages: [], links: [], reactions: [], attachments: [] };
        return readThreadPage(ctx, existing, input.before, input.limit);
      }

      const threadId = input.channelId
        ? await channelThreadId(ctx, input.channelId)
        : input.workItemId
          ? await workItemThreadId(ctx, input.workItemId)
          : await readableThreadId(ctx, input.threadId as string);

      return readThreadPage(ctx, threadId, input.before, input.limit);
    }),

  send: workspaceProcedure
    .meta({
      permission: 'channel:post',
      ai: {
        expose: true,
        description:
          'Post a message to a channel timeline or to a reply thread. Mentions are passed already resolved, so the inbox never has to re-parse a body.',
        mutation: true,
        risk: 'medium',
      },
    })
    .input(
      z
        .object({
          workspaceId: uuid.optional(),
          channelId: uuid.optional(),
          threadId: uuid.optional(),
          /** A work item's own thread — what other trackers call its comments. */
          workItemId: uuid.optional(),
          /** Replying to a message creates that message's thread if it has none. */
          replyToMessageId: uuid.optional(),
          body: z.string().trim().min(1).max(10_000),
          bodyRich: z.record(z.string(), z.unknown()).optional(),
          mentions: z.array(mentionSchema).max(50).default([]),
        })
        .refine(
          (value) =>
            [value.channelId, value.threadId, value.workItemId, value.replyToMessageId].filter(
              Boolean,
            ).length === 1,
          'pass exactly one of channelId, threadId, workItemId or replyToMessageId',
        ),
    )
    .mutation(async ({ ctx, input }) => {
      const target = await resolveWriteTarget(ctx, input);
      // Posting in a channel is joining it. A work item's thread has no such
      // gate: anyone who can see the item can comment on it, which is what
      // makes a work item thread and a channel thread the same object with
      // different doors.
      if (target.channelId) await assertCanPost(ctx, target.channelId);

      const [created] = await ctx.db
        .insert(messages)
        .values({
          workspaceId: ctx.workspace.id,
          threadId: target.threadId,
          channelId: target.channelId,
          authorId: ctx.actor.userId,
          body: input.body,
          ...(input.bodyRich ? { bodyRich: input.bodyRich } : {}),
          mentions: input.mentions,
        })
        .returning(messageColumns);

      if (!created) throw errors.internal('message insert returned no row');

      const now = created.createdAt ?? new Date();

      // Counters, kept on the row rather than counted on read. A channel list
      // orders by last activity, and ordering by a subquery over every message
      // in the workspace is the query that stops working at the size where it
      // matters.
      await ctx.db
        .update(threads)
        .set({
          messageCount: sql`${threads.messageCount} + 1`,
          lastMessageAt: now,
        })
        .where(eq(threads.id, target.threadId));

      if (target.channelId) {
        await ctx.db
          .update(channels)
          .set({
            messageCount: sql`${channels.messageCount} + 1`,
            lastMessageAt: now,
          })
          .where(eq(channels.id, target.channelId));
      }

      if (target.rootMessageId) {
        await ctx.db
          .update(messages)
          .set({ replyCount: sql`${messages.replyCount} + 1` })
          .where(eq(messages.id, target.rootMessageId));
      }

      // Mentioning a work item is an edge in the same table a conversion
      // writes to, with a different link type. One row shape serves both
      // directions: read by work item for the item's discussions, by message
      // for the chip in chat.
      //
      // Written after the message exists so the foreign key holds, and inside
      // the same transaction so a link can never outlive the message it is on.
      const mentionedItems = [
        ...new Set(
          input.mentions
            .filter((mention) => mention.type === 'work_item' && mention.id)
            .map((mention) => mention.id as string),
        ),
      ];

      if (mentionedItems.length > 0) {
        // Silently skips an id from another workspace: row-level security means
        // the select cannot see it, and a mention that names nothing readable
        // should not fail the message someone just wrote.
        const reachable = await ctx.db
          .select({ id: workItems.id })
          .from(workItems)
          .where(
            and(
              eq(workItems.workspaceId, ctx.workspace.id),
              inArray(workItems.id, mentionedItems),
              isNull(workItems.deletedAt),
            ),
          );

        if (reachable.length > 0) {
          await ctx.db
            .insert(workItemMessageLinks)
            .values(
              reachable.map((item) => ({
                workspaceId: ctx.workspace.id,
                workItemId: item.id,
                messageId: created.id,
                linkType: 'mentioned_in' as const,
                createdById: ctx.actor.userId,
              })),
            )
            .onConflictDoNothing();
        }
      }

      /**
       * Who this message names.
       *
       * `everyone` and `channel` have been in the mention vocabulary since the
       * schema was written and reached nobody: only `type === 'user'` was ever
       * read, so `@channel` validated, stored, rendered — and notified no one.
       * They resolve to the channel's live membership, which is also why they
       * are meaningless on a work item's thread and are skipped there.
       */
      const named = new Set(
        input.mentions
          .filter((mention) => mention.type === 'user' && mention.id)
          .map((mention) => mention.id as string),
      );

      const addressesEveryone = input.mentions.some(
        (mention) => mention.type === 'everyone' || mention.type === 'channel',
      );

      /**
       * `@team` — the user groups a workspace already has.
       *
       * `team` has been in the mention vocabulary since the schema was written
       * and, like `channel` before it, reached nobody: a team mention
       * validated, stored and rendered, and notified no one in it.
       *
       * Resolved through `team_members` rather than through the channel, and
       * that difference is deliberate: naming a team means the people in that
       * team, whether or not they are all in this channel. Anybody who cannot
       * see the channel is filtered out below by the same membership read the
       * `@channel` path uses, so this cannot be used to tell somebody about a
       * conversation they have no access to.
       */
      const namedTeams = input.mentions
        .filter((mention) => mention.type === 'team' && mention.id)
        .map((mention) => mention.id as string);

      if (namedTeams.length > 0) {
        const inTeams = await ctx.db
          .select({ userId: teamMembers.userId })
          .from(teamMembers)
          .where(
            and(
              eq(teamMembers.workspaceId, ctx.workspace.id),
              inArray(teamMembers.teamId, namedTeams),
            ),
          );

        if (target.channelId) {
          /**
           * Only those who can already see this channel.
           *
           * A public channel is readable by the whole workspace, so everyone in
           * the team qualifies. A private one is not: naming a team in it must
           * not tell the half of that team who are not in it that the
           * conversation exists. Silently not notifying them is the correct
           * outcome — the alternative is the leak.
           */
          const [row] = await ctx.db
            .select({ type: channels.type })
            .from(channels)
            .where(eq(channels.id, target.channelId))
            .limit(1);

          if (row?.type === 'public') {
            for (const member of inTeams) named.add(member.userId);
          } else {
            const inChannel = await ctx.db
              .select({ userId: channelMembers.userId })
              .from(channelMembers)
              .where(
                and(
                  eq(channelMembers.channelId, target.channelId),
                  inArray(
                    channelMembers.userId,
                    inTeams.map((member) => member.userId),
                  ),
                  isNull(channelMembers.leftAt),
                ),
              );
            for (const member of inChannel) named.add(member.userId);
          }
        } else {
          // A work item's thread. Workspace membership is the whole access
          // rule there, and every team member has it by definition.
          for (const member of inTeams) named.add(member.userId);
        }
      }

      if (addressesEveryone && target.channelId) {
        const everyone = await ctx.db
          .select({ userId: channelMembers.userId })
          .from(channelMembers)
          .where(
            and(
              eq(channelMembers.channelId, target.channelId),
              isNull(channelMembers.leftAt),
              // Muting is the one preference that has to be honoured here
              // rather than at delivery: someone who muted a channel asked not
              // to be pulled into it by a broadcast, which is the whole reason
              // people mute channels.
              eq(channelMembers.isMuted, false),
            ),
          );
        for (const member of everyone) named.add(member.userId);
      }

      // Never the author, whichever route put them in the set. Being notified
      // of your own `@channel` is the kind of small wrongness that makes a
      // product feel unfinished.
      named.delete(ctx.actor.userId);

      /**
       * Anybody who set this channel to notify them about nothing.
       *
       * Honoured here rather than at delivery, and it applies to a direct
       * mention too — which is the point. "Nothing from this channel reaches
       * me" that still let a colleague through by typing your name is a
       * setting that does not do what it says, and the channel people set it
       * on is exactly the one where somebody will type your name.
       *
       * Muting is the neighbouring, different control: it quietens the sidebar
       * and still lets a mention through.
       */
      if (named.size > 0 && target.channelId) {
        const silenced = await ctx.db
          .select({ userId: channelMembers.userId })
          .from(channelMembers)
          .where(
            and(
              eq(channelMembers.channelId, target.channelId),
              inArray(channelMembers.userId, [...named]),
              eq(channelMembers.notificationLevel, 'none'),
              isNull(channelMembers.leftAt),
            ),
          );
        for (const member of silenced) named.delete(member.userId);
      }

      const mentioned = [...named];

      if (mentioned.length > 0) {
        // A mention is a notification, not a new mechanism. `notify`
        // de-duplicates, so mentioning someone twice in one message reaches
        // them once.
        await notify(
          ctx,
          mentioned.map((userId) => ({
            userId,
            type: 'mention' as const,
            entityType: 'message' as const,
            entityId: created.id,
            title: 'You were mentioned',
            body: input.body.slice(0, 280),
            ...(conversationUrl(target) ? { url: conversationUrl(target) as string } : {}),
          })),
        );

        /**
         * The badge count.
         *
         * `unread_mention_count` was zeroed by `markRead` and incremented by
         * nothing, so it was permanently 0 and the badge it exists for could
         * never appear. Counted rather than derived because "three people said
         * your name" is not recoverable from two timestamps — unlike "there is
         * something new here", which `hasUnread` derives and never drifts.
         */
        if (target.channelId) {
          await ctx.db
            .update(channelMembers)
            .set({ unreadMentionCount: sql`${channelMembers.unreadMentionCount} + 1` })
            .where(
              and(
                eq(channelMembers.channelId, target.channelId),
                inArray(channelMembers.userId, mentioned),
                isNull(channelMembers.leftAt),
              ),
            );
        }
      }

      // The people this message is for beyond anyone it names: the other side of
      // a direct message, the people in a thread, the assignees of a task. Only
      // a mention used to notify, so all of these arrived silently.
      await notifyConversation(ctx, target, created.id, input.body, new Set(mentioned));

      // Announced where the conversation lives. A work item's thread fans out
      // on the item's topic, which the item's own page is already watching, so
      // a comment arrives there without the page knowing chat exists.
      ctx.emit({
        topic: target.channelId
          ? topics.channel(ctx.workspace.id, target.channelId)
          : topics.workItem(ctx.workspace.id, target.workItemId as string),
        type: 'message.created',
        // Thin on purpose. It travels to sockets whose access may have changed a
        // moment ago; the client reads the message back through a procedure,
        // where visibility is checked again.
        payload: {
          id: created.id,
          threadId: target.threadId,
          channelId: target.channelId,
          authorId: ctx.actor.userId,
        },
      });

      return created;
    }),

  edit: workspaceProcedure
    .meta({
      permission: 'channel:post',
      ai: {
        expose: true,
        description: 'Edit your own message. Editing someone else’s is not possible at any role.',
        mutation: true,
        risk: 'medium',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        body: z.string().trim().min(1).max(10_000),
        bodyRich: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const message = await readVisibleMessage(ctx, input.id);

      // Deliberately not a permission an admin can hold. Deleting someone's
      // message is moderation; rewriting one is putting words in their mouth,
      // and the audit trail cannot tell the difference afterwards.
      if (message.authorId !== ctx.actor.userId) {
        throw errors.forbidden('edit someone else’s message');
      }

      const [updated] = await ctx.db
        .update(messages)
        .set({
          body: input.body,
          ...(input.bodyRich ? { bodyRich: input.bodyRich } : {}),
          // An edited message is found by what it says now.
          embedding: null,
          editedAt: new Date(),
        })
        .where(eq(messages.id, input.id))
        .returning(messageColumns);

      if (!updated) throw errors.internal('message update returned no row');

      if (message.channelId) {
        ctx.emit({
          topic: topics.channel(ctx.workspace.id, message.channelId),
          type: 'message.edited',
          payload: { id: input.id, threadId: message.threadId },
        });
      }

      return updated;
    }),

  remove: workspaceProcedure
    .meta({
      permission: 'message:delete_own',
      ai: {
        expose: false,
        description: 'Delete a message.',
        mutation: true,
        risk: 'destructive',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      const message = await readVisibleMessage(ctx, input.id);

      // `message:delete_own` got the caller this far. Deleting someone else's
      // is a second, higher permission, checked here because the choke point
      // can only check one per procedure and the answer depends on the row.
      //
      // Split by actor kind the same way the choke point does. An agent acts on
      // a person's behalf and is bounded more tightly than they are, so asking
      // `can` for both would silently hand an agent a moderation power its own
      // grant withholds.
      const mayDeleteAny =
        ctx.actor.kind === 'agent'
          ? agentCan(ctx.role, 'message:delete_any')
          : can(ctx.role, 'message:delete_any');

      if (message.authorId !== ctx.actor.userId && !mayDeleteAny) {
        throw errors.forbidden('delete someone else’s message');
      }

      await ctx.db.update(messages).set({ deletedAt: new Date() }).where(eq(messages.id, input.id));

      // The counters are not decremented. They order and badge a conversation,
      // and a tombstone still occupies a place in it — a channel whose count
      // walked backwards every time somebody tidied up would reorder itself for
      // everyone.
      if (message.channelId) {
        ctx.emit({
          topic: topics.channel(ctx.workspace.id, message.channelId),
          type: 'message.deleted',
          payload: { id: input.id, threadId: message.threadId },
        });
      }

      return { id: input.id, deleted: true };
    }),

  react: workspaceProcedure
    .meta({
      permission: 'channel:post',
      ai: {
        expose: true,
        description:
          'Toggle an emoji reaction on a message. Reacting twice with the same emoji removes it.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        /** Shortcode without colons, e.g. `thumbsup`. */
        emoji: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .regex(/^[a-z0-9_+-]+$/, 'a shortcode looks like `thumbsup`'),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const message = await readVisibleMessage(ctx, input.id);

      const [existing] = await ctx.db
        .select({ id: reactions.id })
        .from(reactions)
        .where(
          and(
            eq(reactions.messageId, input.id),
            eq(reactions.userId, ctx.actor.userId),
            eq(reactions.emoji, input.emoji),
          ),
        )
        .limit(1);

      // A toggle rather than separate add and remove verbs: the UI has one
      // affordance, and two procedures would let a double click insert a row
      // the unique index then refuses.
      if (existing) {
        await ctx.db.delete(reactions).where(eq(reactions.id, existing.id));
      } else {
        await ctx.db.insert(reactions).values({
          workspaceId: ctx.workspace.id,
          messageId: input.id,
          userId: ctx.actor.userId,
          emoji: input.emoji,
        });

        // Only on adding, and never for reacting to your own message. Taking a
        // reaction back does not un-notify: the moment has passed either way.
        if (message.authorId && message.authorId !== ctx.actor.userId) {
          await notify(ctx, [
            {
              userId: message.authorId,
              type: 'reaction',
              entityType: 'message',
              entityId: input.id,
              title: 'Reacted to your message',
              body: `:${input.emoji}:`,
              metadata: { emoji: input.emoji },
              ...(message.channelId ? { url: `/c/${message.channelId}` } : {}),
            },
          ]);
        }
      }

      if (message.channelId) {
        ctx.emit({
          topic: topics.channel(ctx.workspace.id, message.channelId),
          type: 'message.reacted',
          payload: { id: input.id, emoji: input.emoji, added: !existing },
        });
      }

      return { id: input.id, emoji: input.emoji, added: !existing };
    }),

  reactions: workspaceProcedure
    .meta({
      permission: 'channel:read',
      ai: { expose: false, description: 'Reactions on a message.', mutation: false, risk: 'low' },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .query(async ({ ctx, input }) => {
      await readVisibleMessage(ctx, input.id);

      const rows = await ctx.db
        .select({ emoji: reactions.emoji, userId: reactions.userId })
        .from(reactions)
        .where(eq(reactions.messageId, input.id))
        .orderBy(asc(reactions.createdAt));

      return { reactions: rows };
    }),

  /**
   * The product's reason to exist, as one procedure.
   *
   * A message becomes a work item and the conversation it came out of travels
   * with it — not as a copy of the text, but as a link back to the message
   * itself. Copying would fork the discussion in two: the item would hold a
   * snapshot that stops updating the moment anyone says anything else, and the
   * thread would carry a decision nothing points at. The link keeps one graph,
   * which is the claim competitors cannot copy quickly because their comments
   * and their chat are different tables.
   */
  /**
   * Pin a message to its channel, or unpin it.
   *
   * `pinned_at` and `pinned_by_id` have been on the row and in `messageColumns`
   * since the schema was written, projected into every list response, and set
   * by nothing — so the client could render a pin indicator that no path could
   * ever turn on.
   *
   * `channel:manage` rather than `channel:post`. A pin is the channel saying
   * "this is the important one", which is a different act from contributing to
   * it, and a pin anybody can set is a pin nobody trusts.
   */
  setPinned: workspaceProcedure
    .meta({
      permission: 'channel:manage',
      ai: {
        expose: true,
        description:
          'Pin a message to its channel so it stays easy to find, or unpin one. Use this for a decision or a link the channel needs to keep returning to, not as a bookmark for yourself.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid, pinned: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const message = await readVisibleMessage(ctx, input.id);

      const [updated] = await ctx.db
        .update(messages)
        .set({
          pinnedAt: input.pinned ? new Date() : null,
          pinnedById: input.pinned ? ctx.actor.userId : null,
        })
        .where(and(eq(messages.id, input.id), eq(messages.workspaceId, ctx.workspace.id)))
        .returning(messageColumns);

      if (!updated) throw errors.notFound('message');

      if (message.channelId) {
        ctx.emit({
          topic: topics.channel(ctx.workspace.id, message.channelId),
          type: 'message.edited',
          payload: { id: input.id, threadId: message.threadId },
        });
      }

      return updated;
    }),

  /**
   * What a channel has pinned, newest pin first.
   *
   * Ordered by when it was pinned rather than when it was written: a pin is an
   * act, and the most recent decision is the one people are looking for.
   */
  pinned: workspaceProcedure
    .meta({
      permission: 'channel:read',
      ai: {
        expose: true,
        description:
          'List the pinned messages in a channel, most recently pinned first. Use this to find what a channel has decided or keeps referring back to, without reading its whole history.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        channelId: uuid,
        limit: z.number().int().min(1).max(100).default(50),
      }),
    )
    .query(async ({ ctx, input }) => {
      // The visibility rule, before any message is read. Without it a caller
      // could list the pins of a private channel they are not in.
      await readVisibleChannel(ctx, input.channelId);

      const rows = await ctx.db
        .select(messageColumns)
        .from(messages)
        .where(
          and(
            eq(messages.workspaceId, ctx.workspace.id),
            eq(messages.channelId, input.channelId),
            isNotNull(messages.pinnedAt),
            isNull(messages.deletedAt),
          ),
        )
        .orderBy(desc(messages.pinnedAt))
        .limit(input.limit);

      return { messages: rows };
    }),

  convertToWorkItem: workspaceProcedure
    .meta({
      permission: 'work_item:create',
      ai: {
        expose: true,
        description:
          'Turn a chat message into a work item, keeping the message as its originating context. Use this when a conversation produces a task. The message is not copied — the item links back to it, so the discussion stays live.',
        mutation: true,
        risk: 'medium',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        messageId: uuid,
        projectId: uuid,
        /** Defaults to the message's own first line. */
        title: z.string().trim().min(1).max(LIMITS.workItemTitle).optional(),
        stateId: uuid.optional(),
        assigneeIds: z.array(uuid).max(20).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const message = await readVisibleMessage(ctx, input.messageId);

      const [source] = await ctx.db
        .select({ body: messages.body })
        .from(messages)
        .where(eq(messages.id, input.messageId))
        .limit(1);

      const title = input.title ?? firstLine(source?.body ?? '');
      if (!title) throw errors.conflict('That message has no text to make a title from.');

      return ctx.db.transaction(async (tx) => {
        const created = await insertWorkItem(ctx, tx, {
          projectId: input.projectId,
          title,
          ...(input.stateId ? { stateId: input.stateId } : {}),
          ...(input.assigneeIds ? { assigneeIds: input.assigneeIds } : {}),
        });

        // The edge itself. `created_from` rather than `mentioned_in`, because
        // the direction matters when reading it back: this message produced
        // that item, and the item's page shows the discussion it came out of.
        await tx.insert(workItemMessageLinks).values({
          workspaceId: ctx.workspace.id,
          workItemId: created.id,
          messageId: input.messageId,
          linkType: 'created_from',
          createdById: ctx.actor.userId,
        });

        await recordActivity(ctx, {
          entityType: 'work_item',
          entityId: created.id,
          action: 'created',
          newValue: created.identifier,
          metadata: { fromMessageId: input.messageId },
        });

        // Announced on the conversation, not on the item. Nobody is watching a
        // work item that did not exist a moment ago; the people who need to see
        // it are the ones reading the channel it came out of.
        if (message.channelId) {
          ctx.emit({
            topic: topics.channel(ctx.workspace.id, message.channelId),
            type: 'message.linked',
            payload: {
              messageId: input.messageId,
              workItemId: created.id,
              identifier: created.identifier,
            },
          });
        }

        return { ...created, messageId: input.messageId };
      });
    }),

  /**
   * The conversations behind one work item.
   *
   * Both directions come out of a single table read by a different column,
   * which is why there is no second query for "mentions" and no third for
   * "created from".
   */
  linksFor: workspaceProcedure
    .meta({
      permission: 'work_item:read',
      ai: {
        expose: true,
        description:
          'List the chat messages linked to a work item — the discussion it was created from, and every message that has mentioned it since.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), workItemId: uuid }))
    .query(async ({ ctx, input }) => {
      await readWorkItem(ctx, input.workItemId);

      const rows = await ctx.db
        .select({
          linkType: workItemMessageLinks.linkType,
          messageId: messages.id,
          channelId: messages.channelId,
          body: messages.body,
          createdAt: messages.createdAt,
          authorName: users.name,
        })
        .from(workItemMessageLinks)
        .innerJoin(messages, eq(messages.id, workItemMessageLinks.messageId))
        .leftJoin(users, eq(users.id, messages.authorId))
        .where(
          and(
            eq(workItemMessageLinks.workspaceId, ctx.workspace.id),
            eq(workItemMessageLinks.workItemId, input.workItemId),
            isNull(messages.deletedAt),
          ),
        )
        .orderBy(desc(messages.createdAt));

      // A link into a channel the reader is not in must not leak the message.
      // Filtered here rather than in SQL because the visibility rule is a
      // predicate on `channels`, and this query does not select from it.
      const visible = [];
      for (const row of rows) {
        if (row.channelId) {
          try {
            await readVisibleChannel(ctx, row.channelId);
          } catch {
            continue;
          }
        }
        visible.push(row);
      }

      return { links: visible };
    }),

  markRead: workspaceProcedure
    .meta({
      permission: 'channel:read',
      ai: {
        expose: false,
        description: 'Mark a channel read up to now.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), channelId: uuid, messageId: uuid.optional() }))
    .mutation(async ({ ctx, input }) => {
      await readVisibleChannel(ctx, input.channelId);

      // Scoped to the caller's own row, and there is no procedure taking a user
      // id — no shape of call could mark someone else's channel read.
      const updated = await ctx.db
        .update(channelMembers)
        .set({
          lastReadAt: new Date(),
          ...(input.messageId ? { lastReadMessageId: input.messageId } : {}),
          unreadMentionCount: 0,
        })
        .where(
          and(
            eq(channelMembers.channelId, input.channelId),
            eq(channelMembers.userId, ctx.actor.userId),
            isNull(channelMembers.leftAt),
          ),
        )
        .returning({ id: channelMembers.id });

      return { channelId: input.channelId, read: updated.length > 0 };
    }),
});

/* -------------------------------------------------------------------------- */
/*  Resolving what a write is actually writing to                              */
/* -------------------------------------------------------------------------- */

interface WriteTarget {
  threadId: string;
  /** Null for a work item's thread, which has no channel. */
  channelId: string | null;
  /** Set when the thread belongs to a work item. */
  workItemId?: string;
  /** Set when this write is a reply, so the root's count can be bumped. */
  rootMessageId?: string;
  /** The channel's type, when this write goes to a channel's own timeline. */
  channelType?: string;
}

async function resolveWriteTarget(
  ctx: WorkspaceContext,
  input: {
    channelId?: string;
    threadId?: string;
    replyToMessageId?: string;
    workItemId?: string;
  },
): Promise<WriteTarget> {
  // `channelThreadId` proves visibility itself, so checking here as well would
  // read the channel twice on the hottest write in the product.
  if (input.channelId) {
    const timeline = await channelTimeline(ctx, input.channelId);
    return {
      threadId: timeline.threadId,
      channelId: input.channelId,
      channelType: timeline.channelType,
    };
  }

  if (input.workItemId) {
    return {
      threadId: await workItemThreadId(ctx, input.workItemId),
      channelId: null,
      workItemId: input.workItemId,
    };
  }

  if (input.threadId) {
    const thread = await readThread(ctx, input.threadId);
    const owner = await ownerOfThread(ctx, thread);
    return {
      threadId: thread.id,
      channelId: owner.channelId,
      ...(owner.workItemId ? { workItemId: owner.workItemId } : {}),
      ...(thread.ownerMessageId ? { rootMessageId: thread.ownerMessageId } : {}),
    };
  }

  const rootId = input.replyToMessageId as string;
  const root = await readVisibleMessage(ctx, rootId);
  if (!root.channelId) throw errors.notFound('message');

  // Most messages never get a reply, so the thread is created on the first one
  // rather than for every message ever sent.
  const [existing] = await ctx.db
    .select({ id: threads.id })
    .from(threads)
    .where(and(eq(threads.ownerMessageId, rootId), isNull(threads.deletedAt)))
    .limit(1);

  if (existing) {
    return { threadId: existing.id, channelId: root.channelId, rootMessageId: rootId };
  }

  const [thread] = await ctx.db
    .insert(threads)
    .values({
      workspaceId: ctx.workspace.id,
      ownerType: 'message',
      ownerMessageId: rootId,
      createdById: ctx.actor.userId,
    })
    .returning({ id: threads.id });

  if (!thread) throw errors.internal('thread insert returned no row');
  return { threadId: thread.id, channelId: root.channelId, rootMessageId: rootId };
}

/** The thread a channel owns — its main timeline. */
async function channelThreadId(ctx: WorkspaceContext, channelId: string): Promise<string> {
  return (await channelTimeline(ctx, channelId)).threadId;
}

/**
 * A channel's timeline thread and what kind of channel it is, from the one
 * visibility read — so telling a direct message from a channel costs nothing.
 */
async function channelTimeline(
  ctx: WorkspaceContext,
  channelId: string,
): Promise<{ threadId: string; channelType: string }> {
  const channel = await readVisibleChannel(ctx, channelId);

  const [thread] = await ctx.db
    .select({ id: threads.id })
    .from(threads)
    .where(and(eq(threads.ownerChannelId, channelId), isNull(threads.deletedAt)))
    .limit(1);

  // Created with the channel, in the same transaction, so its absence is a
  // broken invariant rather than a missing feature.
  if (!thread) throw errors.internal(`channel ${channelId} has no timeline thread`);
  return { threadId: thread.id, channelType: channel.type };
}

/** A thread the caller may read, having proved it through its owning channel. */
async function readableThreadId(ctx: WorkspaceContext, threadId: string): Promise<string> {
  const thread = await readThread(ctx, threadId);
  await ownerOfThread(ctx, thread);
  return thread.id;
}

async function readThread(ctx: WorkspaceContext, threadId: string) {
  const [thread] = await ctx.db
    .select({
      id: threads.id,
      ownerType: threads.ownerType,
      ownerChannelId: threads.ownerChannelId,
      ownerMessageId: threads.ownerMessageId,
      ownerWorkItemId: threads.ownerWorkItemId,
    })
    .from(threads)
    .where(
      and(
        eq(threads.workspaceId, ctx.workspace.id),
        eq(threads.id, threadId),
        isNull(threads.deletedAt),
      ),
    )
    .limit(1);

  if (!thread) throw errors.notFound('thread');
  return thread;
}

interface ThreadOwner {
  channelId: string | null;
  workItemId?: string;
}

/**
 * What a thread belongs to, with access proved on the way.
 *
 * The two owners differ in who decides access, which is the whole reason this
 * function exists rather than a column read. A channel thread is decided by
 * channel membership, which row-level security cannot see. A work item thread
 * is decided by the workspace, which row-level security already enforces — so
 * reaching the row at all is the proof.
 *
 * A reply thread is owned by a message rather than by either, so it walks one
 * step up. Skipping that walk is how a private channel's replies would become
 * readable by thread id alone.
 */
async function ownerOfThread(
  ctx: WorkspaceContext,
  thread: {
    ownerType: string;
    ownerChannelId: string | null;
    ownerMessageId: string | null;
    ownerWorkItemId: string | null;
  },
): Promise<ThreadOwner> {
  if (thread.ownerChannelId) {
    await readVisibleChannel(ctx, thread.ownerChannelId);
    return { channelId: thread.ownerChannelId };
  }

  if (thread.ownerWorkItemId) {
    await readWorkItem(ctx, thread.ownerWorkItemId);
    return { channelId: null, workItemId: thread.ownerWorkItemId };
  }

  if (thread.ownerMessageId) {
    const root = await readVisibleMessage(ctx, thread.ownerMessageId);
    return {
      channelId: root.channelId,
      ...(root.channelId ? {} : { workItemId: await workItemForThread(ctx, root.threadId) }),
    };
  }

  // Document threads are reached through the document router, where the
  // document decides access.
  throw errors.notFound('thread');
}

/** The work item behind a thread, for a reply whose root has no channel. */
async function workItemForThread(ctx: WorkspaceContext, threadId: string): Promise<string> {
  const [row] = await ctx.db
    .select({ ownerWorkItemId: threads.ownerWorkItemId })
    .from(threads)
    .where(and(eq(threads.workspaceId, ctx.workspace.id), eq(threads.id, threadId)))
    .limit(1);

  if (!row?.ownerWorkItemId) throw errors.notFound('thread');
  return row.ownerWorkItemId;
}

/**
 * A work item the caller may reach.
 *
 * Unlike a channel this needs no predicate of its own: a work item is visible
 * to the workspace, and row-level security has already scoped the query to it.
 */
async function readWorkItem(ctx: WorkspaceContext, id: string) {
  const [item] = await ctx.db
    .select({
      id: workItems.id,
      projectId: workItems.projectId,
      title: workItems.title,
      sequence: workItems.sequence,
      stateId: workItems.stateId,
    })
    .from(workItems)
    .where(
      and(
        eq(workItems.workspaceId, ctx.workspace.id),
        eq(workItems.id, id),
        isNull(workItems.deletedAt),
      ),
    )
    .limit(1);

  if (!item) throw errors.notFound('work item');
  return item;
}

/**
 * The thread a work item owns — what other trackers call its comments.
 *
 * Created on first use rather than with the item, because most work items never
 * get a comment and a row per item would be a table the size of the tracker
 * holding nothing. A channel is the opposite case: it exists to be spoken in,
 * so its thread is created with it.
 */
async function workItemThreadId(ctx: WorkspaceContext, workItemId: string): Promise<string> {
  await readWorkItem(ctx, workItemId);

  const [existing] = await ctx.db
    .select({ id: threads.id })
    .from(threads)
    .where(and(eq(threads.ownerWorkItemId, workItemId), isNull(threads.deletedAt)))
    .limit(1);

  if (existing) return existing.id;

  const [thread] = await ctx.db
    .insert(threads)
    .values({
      workspaceId: ctx.workspace.id,
      ownerType: 'work_item',
      ownerWorkItemId: workItemId,
      createdById: ctx.actor.userId,
    })
    .returning({ id: threads.id });

  if (!thread) throw errors.internal('thread insert returned no row');
  return thread.id;
}

/** A message the caller may read, proved through the channel that holds it. */
async function readVisibleMessage(ctx: WorkspaceContext, id: string) {
  const [message] = await ctx.db
    .select({
      id: messages.id,
      threadId: messages.threadId,
      channelId: messages.channelId,
      authorId: messages.authorId,
    })
    .from(messages)
    .where(
      and(
        eq(messages.workspaceId, ctx.workspace.id),
        eq(messages.id, id),
        isNull(messages.deletedAt),
      ),
    )
    .limit(1);

  if (!message) throw errors.notFound('message');

  // The row was reachable because row-level security scopes to the workspace.
  // That is not the question — the question is whether the caller is in the
  // conversation, and only the channel can answer it.
  if (message.channelId) await readVisibleChannel(ctx, message.channelId);
  return message;
}

/** The first line of a message, for a work item title made out of it. */
function firstLine(body: string): string {
  const line = body.split('\n', 1)[0]?.trim() ?? '';
  return line.length > LIMITS.workItemTitle ? `${line.slice(0, LIMITS.workItemTitle - 1)}…` : line;
}

/**
 * The work items these messages point at.
 *
 * Fetched alongside the page of messages rather than per message: a chip on
 * every line would otherwise be one query per line, which is the shape that
 * looks fine in a channel with four messages and falls over in one with four
 * hundred.
 *
 * The state is read live rather than stored on the link, which is the whole
 * point of a chip — a mention written last week shows what the item is now, not
 * what it was when someone typed it.
 */
async function linksForMessages(ctx: WorkspaceContext, messageIds: string[]) {
  if (messageIds.length === 0) return [];

  return ctx.db
    .select({
      messageId: workItemMessageLinks.messageId,
      linkType: workItemMessageLinks.linkType,
      workItemId: workItems.id,
      title: workItems.title,
      sequence: workItems.sequence,
      projectKey: projects.key,
      stateName: states.name,
      stateGroup: states.group,
    })
    .from(workItemMessageLinks)
    .innerJoin(workItems, eq(workItems.id, workItemMessageLinks.workItemId))
    .innerJoin(projects, eq(projects.id, workItems.projectId))
    .leftJoin(states, eq(states.id, workItems.stateId))
    .where(
      and(
        eq(workItemMessageLinks.workspaceId, ctx.workspace.id),
        inArray(workItemMessageLinks.messageId, messageIds),
        isNull(workItems.deletedAt),
      ),
    );
}

/**
 * Reactions on a page of messages.
 *
 * One query for the page rather than one per message, for the same reason the
 * chips are: a row of counts under every line is otherwise a query per line,
 * which is fine in a channel with four messages and falls over in one with four
 * hundred.
 */
async function reactionsForMessages(ctx: WorkspaceContext, messageIds: string[]) {
  if (messageIds.length === 0) return [];

  return ctx.db
    .select({
      messageId: reactions.messageId,
      emoji: reactions.emoji,
      userId: reactions.userId,
    })
    .from(reactions)
    .where(
      and(eq(reactions.workspaceId, ctx.workspace.id), inArray(reactions.messageId, messageIds)),
    )
    .orderBy(asc(reactions.createdAt));
}

/** The reply thread a message roots, if anyone has written one. */
async function existingReplyThread(
  ctx: WorkspaceContext,
  rootMessageId: string,
): Promise<string | null> {
  // Access is the root message's access, proved before looking for its thread.
  await readVisibleMessage(ctx, rootMessageId);

  const [thread] = await ctx.db
    .select({ id: threads.id })
    .from(threads)
    .where(
      and(
        eq(threads.workspaceId, ctx.workspace.id),
        eq(threads.ownerMessageId, rootMessageId),
        isNull(threads.deletedAt),
      ),
    )
    .limit(1);

  return thread?.id ?? null;
}

/** One page of a thread, with the chips and reactions that belong to it. */
async function readThreadPage(
  ctx: WorkspaceContext,
  threadId: string,
  before: Date | undefined,
  limit: number,
) {
  const where: SQL[] = [
    eq(messages.workspaceId, ctx.workspace.id),
    eq(messages.threadId, threadId),
    isNull(messages.deletedAt),
  ];

  if (before) where.push(lt(messages.createdAt, before));

  const rows = await ctx.db
    .select({
      ...messageColumns,
      authorName: users.name,
      authorImage: users.image,
    })
    .from(messages)
    .leftJoin(users, eq(users.id, messages.authorId))
    .where(and(...where))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(limit);

  const ids = rows.map((row) => row.id);
  return {
    threadId: threadId as string | null,
    messages: rows,
    links: await linksForMessages(ctx, ids),
    reactions: await reactionsForMessages(ctx, ids),
    attachments: await attachmentsForMessages(ctx, ids),
  };
}

/**
 * Files on a page of messages.
 *
 * Metadata only — no signed URLs. Signing every attachment on every timeline
 * read would be one signature per file per poll, and most are never clicked;
 * `attachment.list` signs on demand for the one somebody actually opens.
 */
async function attachmentsForMessages(ctx: WorkspaceContext, messageIds: string[]) {
  if (messageIds.length === 0) return [];

  return ctx.db
    .select({
      id: attachments.id,
      messageId: attachments.entityId,
      fileName: attachments.fileName,
      mimeType: attachments.mimeType,
      sizeBytes: attachments.sizeBytes,
      // Who posted it, so the interface can offer rename and remove to the one
      // person entitled to them rather than to everybody.
      uploadedById: attachments.uploadedById,
    })
    .from(attachments)
    .where(
      and(
        eq(attachments.workspaceId, ctx.workspace.id),
        eq(attachments.entityType, 'message'),
        inArray(attachments.entityId, messageIds),
        isNull(attachments.deletedAt),
      ),
    );
}

/** Where a notification about a message in this conversation should open. */
function conversationUrl(target: WriteTarget): string | undefined {
  if (target.channelId) {
    return target.rootMessageId
      ? `/c/${target.channelId}?thread=${target.rootMessageId}`
      : `/c/${target.channelId}`;
  }
  return target.workItemId ? `/i/${target.workItemId}` : undefined;
}

/**
 * Notify the people a message is for, other than anyone it already named.
 *
 * - A reply in a thread: its root's author and everyone who has replied.
 * - A direct message: the other people in the conversation, unless they muted
 *   it or asked to hear nothing from it.
 * - A comment on a task: the people assigned to it.
 *
 * Anyone already told by a mention is left out, so being named in a reply is
 * one notification, not two. Only paths that need a lookup make one, so an
 * ordinary channel message costs nothing extra.
 */
async function notifyConversation(
  ctx: WorkspaceContext,
  target: WriteTarget,
  messageId: string,
  body: string,
  alreadyTold: Set<string>,
): Promise<void> {
  const url = conversationUrl(target);
  const preview = body.slice(0, 280);
  let recipients: string[] = [];
  let entry: Omit<NotificationEntry, 'userId'> | null = null;

  if (target.rootMessageId) {
    const rows = await ctx.db
      .select({ userId: messages.authorId })
      .from(messages)
      .where(
        and(
          eq(messages.workspaceId, ctx.workspace.id),
          isNull(messages.deletedAt),
          or(eq(messages.id, target.rootMessageId), eq(messages.threadId, target.threadId)),
        ),
      );
    recipients = rows.map((row) => row.userId).filter((id): id is string => Boolean(id));
    entry = {
      type: 'comment',
      entityType: 'message',
      entityId: messageId,
      title: 'New reply in a thread you are in',
      body: preview,
      ...(url ? { url } : {}),
    };
  } else if (
    target.channelId &&
    (target.channelType === 'dm' || target.channelType === 'group_dm')
  ) {
    const rows = await ctx.db
      .select({ userId: channelMembers.userId })
      .from(channelMembers)
      .where(
        and(
          eq(channelMembers.channelId, target.channelId),
          isNull(channelMembers.leftAt),
          eq(channelMembers.isMuted, false),
          ne(channelMembers.notificationLevel, 'none'),
        ),
      );
    recipients = rows.map((row) => row.userId);
    entry = {
      type: 'direct_message',
      entityType: 'message',
      entityId: messageId,
      title: 'New direct message',
      body: preview,
      ...(url ? { url } : {}),
    };
  } else if (target.workItemId) {
    const rows = await ctx.db
      .select({ userId: workItemAssignees.userId })
      .from(workItemAssignees)
      .where(eq(workItemAssignees.workItemId, target.workItemId));
    recipients = rows.map((row) => row.userId);
    entry = {
      type: 'comment',
      entityType: 'work_item',
      entityId: target.workItemId,
      title: 'New comment on a task assigned to you',
      body: preview,
      ...(url ? { url } : {}),
    };
  }

  let wanted = [...new Set(recipients)].filter(
    (id) => id !== ctx.actor.userId && !alreadyTold.has(id),
  );
  if (!entry || wanted.length === 0) return;

  // A reply in a channel honours "nothing from this channel reaches me", the
  // same as a mention does. Asked only when there is somebody to ask about.
  if (target.rootMessageId && target.channelId) {
    const silenced = await ctx.db
      .select({ userId: channelMembers.userId })
      .from(channelMembers)
      .where(
        and(
          eq(channelMembers.channelId, target.channelId),
          inArray(channelMembers.userId, wanted),
          eq(channelMembers.notificationLevel, 'none'),
          isNull(channelMembers.leftAt),
        ),
      );
    const quiet = new Set(silenced.map((row) => row.userId));
    wanted = wanted.filter((id) => !quiet.has(id));
    if (wanted.length === 0) return;
  }

  const shared = entry;
  await notify(
    ctx,
    wanted.map((userId) => ({ userId, ...shared })),
  );
}
