import {
  and,
  asc,
  channelMembers,
  channels,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  messages,
  reactions,
  sql,
  teamMembers,
  threads,
  users,
  workItemMessageLinks,
  workItems,
} from '@sprintwire/db';
import { topics } from '@sprintwire/realtime';
import { LIMITS, agentCan, can, errors } from '@sprintwire/shared';
import { z } from 'zod';
import { notify, recordActivity } from '../lib/activity.js';
import { assertCanPost, readVisibleChannel } from '../lib/channel-access.js';
import { firstLine } from '../lib/message/enrich.js';
import { conversationUrl, notifyConversation } from '../lib/message/notify.js';
import { mentionSchema } from '../lib/message/schema.js';
import {
  channelThreadId,
  existingReplyThread,
  messageColumns,
  readThreadPage,
  readVisibleMessage,
  readWorkItem,
  readableThreadId,
  resolveWriteTarget,
  workItemThreadId,
} from '../lib/message/thread.js';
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

  markUnread: workspaceProcedure
    .meta({
      permission: 'channel:read',
      ai: {
        expose: false,
        description: 'Mark a channel unread from a given message, to come back to it.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), channelId: uuid, messageId: uuid }))
    .mutation(async ({ ctx, input }) => {
      const message = await readVisibleMessage(ctx, input.messageId);
      // The message has to be one of this channel's own — a reply lives in a
      // thread and has no place on the channel's unread line.
      if (message.channelId !== input.channelId) throw errors.notFound('message');

      // Unread is `lastMessageAt > lastReadAt`, so "unread from here" is a read
      // position a millisecond before this message. Like `markRead`, it touches
      // only the caller's own membership row.
      const updated = await ctx.db
        .update(channelMembers)
        .set({
          lastReadAt: new Date(message.createdAt.getTime() - 1),
          lastReadMessageId: null,
        })
        .where(
          and(
            eq(channelMembers.channelId, input.channelId),
            eq(channelMembers.userId, ctx.actor.userId),
            isNull(channelMembers.leftAt),
          ),
        )
        .returning({ id: channelMembers.id });

      return { channelId: input.channelId, unread: updated.length > 0 };
    }),
});

/* -------------------------------------------------------------------------- */
/*  Resolving what a write is actually writing to                              */
/* -------------------------------------------------------------------------- */
