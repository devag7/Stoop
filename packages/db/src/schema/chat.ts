/**
 * Chat, threads, and the task <-> chat unification edge.
 *
 * THE RULE OF THIS FILE: there is exactly one conversation system.
 *
 *   threads  — a conversation. Owned by a channel (its main timeline), a
 *              message (a reply thread), a work item (what other trackers call
 *              "comments"), or a document (inline discussion).
 *   messages — every utterance in the product. A work item comment and a chat
 *              reply are the same row shape in the same table, discriminated
 *              only by which thread they belong to.
 *
 * There is deliberately no `comments` table. Adding one re-forks the graph and
 * destroys the one claim competitors cannot copy quickly (PROJECT.md §16.10).
 */

import { relations, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import {
  aiColumns,
  primaryId,
  searchTsvColumn,
  softDelete,
  timestamps,
  tsvExpression,
} from './_shared.js';
import {
  channelMemberRoleEnum,
  channelTypeEnum,
  messageKindEnum,
  notificationLevelEnum,
  scheduledMessageStatusEnum,
  threadOwnerTypeEnum,
  workItemMessageLinkTypeEnum,
} from './enums.js';
import { users, workspaces } from './identity.js';
import { projects } from './projects.js';
import { workItems } from './work-items.js';

/* -------------------------------------------------------------------------- */
/*  Channels                                                                   */
/* -------------------------------------------------------------------------- */

export const channels = pgTable(
  'channels',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    type: channelTypeEnum('type').notNull().default('public'),

    /** `NULL` for `dm` / `group_dm`, where the title is derived from members. */
    name: text('name'),
    slug: text('slug'),
    topic: text('topic'),
    description: text('description'),

    /** Optional binding to a project — powers the project's own channel. */
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),

    isDefault: boolean('is_default').notNull().default(false),
    archivedAt: timestamp('archived_at', { withTimezone: true, mode: 'date' }),

    lastMessageAt: timestamp('last_message_at', { withTimezone: true, mode: 'date' }),
    messageCount: integer('message_count').notNull().default(0),

    externalSource: text('external_source'),
    externalId: text('external_id'),

    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
    ...softDelete(),
  },
  (table) => [
    uniqueIndex('channels_workspace_slug_uq').on(table.workspaceId, table.slug),
    index('channels_workspace_idx').on(table.workspaceId),
    index('channels_workspace_type_idx').on(table.workspaceId, table.type),
    index('channels_workspace_last_message_idx').on(table.workspaceId, table.lastMessageAt),
    index('channels_project_idx').on(table.projectId),
    index('channels_created_by_idx').on(table.createdById),
    index('channels_external_idx').on(table.workspaceId, table.externalSource, table.externalId),
    check(
      'channels_named_unless_dm_ck',
      sql`${table.type} IN ('dm', 'group_dm') OR ${table.name} IS NOT NULL`,
    ),
  ],
);

export const channelMembers = pgTable(
  'channel_members',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: channelMemberRoleEnum('role').notNull().default('member'),
    notificationLevel: notificationLevelEnum('notification_level').notNull().default('all'),

    lastReadAt: timestamp('last_read_at', { withTimezone: true, mode: 'date' }),
    lastReadMessageId: uuid('last_read_message_id'),
    unreadMentionCount: integer('unread_mention_count').notNull().default(0),

    isMuted: boolean('is_muted').notNull().default(false),
    isStarred: boolean('is_starred').notNull().default(false),
    joinedAt: timestamp('joined_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    leftAt: timestamp('left_at', { withTimezone: true, mode: 'date' }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('channel_members_channel_user_uq').on(table.channelId, table.userId),
    index('channel_members_workspace_idx').on(table.workspaceId),
    index('channel_members_workspace_user_idx').on(table.workspaceId, table.userId),
    index('channel_members_channel_idx').on(table.channelId),
    index('channel_members_user_idx').on(table.userId),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Threads — the shared abstraction                                           */
/* -------------------------------------------------------------------------- */

/**
 * Exactly one owner column is non-null, enforced by `threads_single_owner_ck`
 * and matched by `owner_type`. Everything that can hold a conversation points
 * at a thread this way, and everything that can be said points at a thread.
 */
export const threads = pgTable(
  'threads',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),

    ownerType: threadOwnerTypeEnum('owner_type').notNull(),
    ownerChannelId: uuid('owner_channel_id').references(() => channels.id, {
      onDelete: 'cascade',
    }),
    /** Root message of a reply thread. Circular with `messages.thread_id` by design. */
    ownerMessageId: uuid('owner_message_id').references((): AnyPgColumn => messages.id, {
      onDelete: 'cascade',
    }),
    ownerWorkItemId: uuid('owner_work_item_id').references(() => workItems.id, {
      onDelete: 'cascade',
    }),
    /** Documents are declared in `documents.ts`; no FK to avoid a module cycle. */
    ownerDocumentId: uuid('owner_document_id'),

    title: text('title'),
    messageCount: integer('message_count').notNull().default(0),
    participantCount: integer('participant_count').notNull().default(0),
    lastMessageAt: timestamp('last_message_at', { withTimezone: true, mode: 'date' }),

    resolvedAt: timestamp('resolved_at', { withTimezone: true, mode: 'date' }),
    resolvedById: uuid('resolved_by_id').references(() => users.id, { onDelete: 'set null' }),

    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
    ...softDelete(),
  },
  (table) => [
    // One main timeline per channel, one reply thread per root message.
    uniqueIndex('threads_owner_channel_uq').on(table.ownerChannelId),
    uniqueIndex('threads_owner_message_uq').on(table.ownerMessageId),
    index('threads_workspace_idx').on(table.workspaceId),
    index('threads_workspace_owner_idx').on(table.workspaceId, table.ownerType),
    index('threads_workspace_last_message_idx').on(table.workspaceId, table.lastMessageAt),
    index('threads_owner_work_item_idx').on(table.ownerWorkItemId),
    index('threads_owner_document_idx').on(table.ownerDocumentId),
    index('threads_resolved_by_idx').on(table.resolvedById),
    index('threads_created_by_idx').on(table.createdById),
    check(
      'threads_single_owner_ck',
      sql`(CASE WHEN ${table.ownerChannelId} IS NOT NULL THEN 1 ELSE 0 END
         + CASE WHEN ${table.ownerMessageId} IS NOT NULL THEN 1 ELSE 0 END
         + CASE WHEN ${table.ownerWorkItemId} IS NOT NULL THEN 1 ELSE 0 END
         + CASE WHEN ${table.ownerDocumentId} IS NOT NULL THEN 1 ELSE 0 END) = 1`,
    ),
    check(
      'threads_owner_type_matches_ck',
      sql`(${table.ownerType} = 'channel'   AND ${table.ownerChannelId}  IS NOT NULL)
       OR (${table.ownerType} = 'message'   AND ${table.ownerMessageId}  IS NOT NULL)
       OR (${table.ownerType} = 'work_item' AND ${table.ownerWorkItemId} IS NOT NULL)
       OR (${table.ownerType} = 'document'  AND ${table.ownerDocumentId} IS NOT NULL)`,
    ),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Messages                                                                   */
/* -------------------------------------------------------------------------- */

/** Resolved mention, written at send time so the inbox never re-parses bodies. */
export interface MessageMention {
  type: 'user' | 'team' | 'channel' | 'work_item' | 'document' | 'everyone';
  id?: string;
  offset?: number;
  length?: number;
}

export const messages = pgTable(
  'messages',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),

    /** Every message lives in a thread. This is the only parent it has. */
    threadId: uuid('thread_id')
      .notNull()
      .references((): AnyPgColumn => threads.id, { onDelete: 'cascade' }),
    /**
     * Denormalised from `threads` so channel reads never join. `NULL` when the
     * owning thread hangs off a work item or a document.
     */
    channelId: uuid('channel_id').references(() => channels.id, { onDelete: 'cascade' }),

    kind: messageKindEnum('kind').notNull().default('user'),
    /** `NULL` for system messages. Bots and agents are real users with `is_bot`. */
    authorId: uuid('author_id').references(() => users.id, { onDelete: 'set null' }),

    /** Plain text mirror — the source of truth for search, AI context, and notifications. */
    body: text('body').notNull().default(''),
    /** TipTap/ProseMirror document. */
    bodyRich: jsonb('body_rich').$type<Record<string, unknown>>(),
    mentions: jsonb('mentions').$type<MessageMention[]>().notNull().default([]),
    /** Structured payload for `system` / `bot` messages (state changes, run results). */
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),

    editedAt: timestamp('edited_at', { withTimezone: true, mode: 'date' }),
    pinnedAt: timestamp('pinned_at', { withTimezone: true, mode: 'date' }),
    pinnedById: uuid('pinned_by_id').references(() => users.id, { onDelete: 'set null' }),

    /** Reply count of the thread this message *roots*, if any. */
    replyCount: integer('reply_count').notNull().default(0),

    externalSource: text('external_source'),
    externalId: text('external_id'),

    ...aiColumns(),
    searchTsv: searchTsvColumn(tsvExpression(['body', 'A'])),

    ...timestamps(),
    ...softDelete(),
  },
  (table) => [
    index('messages_workspace_idx').on(table.workspaceId),
    // The two hot reads: a thread in order, and a channel timeline in order.
    index('messages_thread_created_idx').on(table.threadId, table.createdAt),
    index('messages_channel_created_idx').on(table.channelId, table.createdAt),
    index('messages_workspace_created_idx').on(table.workspaceId, table.createdAt),
    index('messages_workspace_author_idx').on(table.workspaceId, table.authorId),
    index('messages_author_idx').on(table.authorId),
    index('messages_pinned_by_idx').on(table.pinnedById),
    index('messages_mentions_idx').using('gin', table.mentions),
    index('messages_external_idx').on(table.workspaceId, table.externalSource, table.externalId),
    index('messages_search_tsv_idx').using('gin', table.searchTsv),
    index('messages_embedding_idx').using('hnsw', table.embedding.op('vector_cosine_ops')),
  ],
);

export const reactions = pgTable(
  'reactions',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Shortcode without colons, e.g. `thumbsup`. */
    emoji: text('emoji').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('reactions_message_user_emoji_uq').on(table.messageId, table.userId, table.emoji),
    index('reactions_workspace_idx').on(table.workspaceId),
    index('reactions_message_idx').on(table.messageId),
    index('reactions_user_idx').on(table.userId),
  ],
);

/* -------------------------------------------------------------------------- */
/*  The unification edge                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Bidirectional work item <-> message link.
 *
 *   created_from — this message produced that work item ("turn into task"); the
 *                  originating thread travels with the item as context.
 *   mentioned_in — the item was `@`-mentioned in this message; the chat renders
 *                  a live status chip and the item renders a backlink.
 *
 * One row serves both directions: read by `work_item_id` for the item's linked
 * conversations, by `message_id` for the chip in chat.
 */
export const workItemMessageLinks = pgTable(
  'work_item_message_links',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    workItemId: uuid('work_item_id')
      .notNull()
      .references(() => workItems.id, { onDelete: 'cascade' }),
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    linkType: workItemMessageLinkTypeEnum('link_type').notNull(),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('work_item_message_links_triple_uq').on(
      table.workItemId,
      table.messageId,
      table.linkType,
    ),
    index('work_item_message_links_workspace_idx').on(table.workspaceId),
    index('work_item_message_links_work_item_idx').on(table.workItemId, table.linkType),
    index('work_item_message_links_message_idx').on(table.messageId),
    index('work_item_message_links_created_by_idx').on(table.createdById),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Relations                                                                  */
/* -------------------------------------------------------------------------- */

export const channelsRelations = relations(channels, ({ one, many }) => ({
  workspace: one(workspaces, { fields: [channels.workspaceId], references: [workspaces.id] }),
  project: one(projects, { fields: [channels.projectId], references: [projects.id] }),
  members: many(channelMembers),
  messages: many(messages),
}));

export const channelMembersRelations = relations(channelMembers, ({ one }) => ({
  channel: one(channels, { fields: [channelMembers.channelId], references: [channels.id] }),
  user: one(users, { fields: [channelMembers.userId], references: [users.id] }),
}));

export const threadsRelations = relations(threads, ({ one, many }) => ({
  workspace: one(workspaces, { fields: [threads.workspaceId], references: [workspaces.id] }),
  ownerChannel: one(channels, { fields: [threads.ownerChannelId], references: [channels.id] }),
  ownerMessage: one(messages, {
    fields: [threads.ownerMessageId],
    references: [messages.id],
  }),
  ownerWorkItem: one(workItems, {
    fields: [threads.ownerWorkItemId],
    references: [workItems.id],
  }),
  messages: many(messages, { relationName: 'threadMessages' }),
}));

export const messagesRelations = relations(messages, ({ one, many }) => ({
  workspace: one(workspaces, { fields: [messages.workspaceId], references: [workspaces.id] }),
  thread: one(threads, {
    relationName: 'threadMessages',
    fields: [messages.threadId],
    references: [threads.id],
  }),
  channel: one(channels, { fields: [messages.channelId], references: [channels.id] }),
  author: one(users, { fields: [messages.authorId], references: [users.id] }),
  reactions: many(reactions),
  workItemLinks: many(workItemMessageLinks),
}));

export const reactionsRelations = relations(reactions, ({ one }) => ({
  message: one(messages, { fields: [reactions.messageId], references: [messages.id] }),
  user: one(users, { fields: [reactions.userId], references: [users.id] }),
}));

export const workItemMessageLinksRelations = relations(workItemMessageLinks, ({ one }) => ({
  workItem: one(workItems, {
    fields: [workItemMessageLinks.workItemId],
    references: [workItems.id],
  }),
  message: one(messages, {
    fields: [workItemMessageLinks.messageId],
    references: [messages.id],
  }),
}));

/* -------------------------------------------------------------------------- */
/*  Inferred types                                                             */
/* -------------------------------------------------------------------------- */

export type Channel = typeof channels.$inferSelect;
export type NewChannel = typeof channels.$inferInsert;
export type ChannelMember = typeof channelMembers.$inferSelect;
export type NewChannelMember = typeof channelMembers.$inferInsert;
export type Thread = typeof threads.$inferSelect;
export type NewThread = typeof threads.$inferInsert;
export type Message = typeof messages.$inferSelect;
export type NewMessage = typeof messages.$inferInsert;
export type Reaction = typeof reactions.$inferSelect;
export type NewReaction = typeof reactions.$inferInsert;
export type WorkItemMessageLink = typeof workItemMessageLinks.$inferSelect;
export type NewWorkItemMessageLink = typeof workItemMessageLinks.$inferInsert;
export type ChannelType = (typeof channelTypeEnum.enumValues)[number];
export type ThreadOwnerType = (typeof threadOwnerTypeEnum.enumValues)[number];
export type WorkItemMessageLinkType = (typeof workItemMessageLinkTypeEnum.enumValues)[number];

/* -------------------------------------------------------------------------- */
/*  Channel bookmarks                                                          */
/* -------------------------------------------------------------------------- */

/**
 * The links a channel needs at hand: the runbook, the dashboard, the design.
 *
 * Distinct from a pinned message, and the distinction is the reason this table
 * exists. A pin says "read this thing somebody said"; a bookmark says "this is
 * where the thing lives", and it is not part of the conversation at all — it
 * survives the message that introduced it being deleted, and it does not push
 * anything off the top of the pinned list.
 */
export const channelBookmarks = pgTable(
  'channel_bookmarks',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    /**
     * Where it points.
     *
     * Stored as given and never fetched by the server. A bookmark is a link
     * somebody typed, and a server that resolved one would be a request to an
     * arbitrary address made from inside the network on a user's say-so — the
     * same reason `call_webhook` is refused by the automation router.
     */
    url: text('url').notNull(),
    emoji: text('emoji'),
    sortOrder: integer('sort_order').notNull().default(0),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
  },
  (table) => [
    index('channel_bookmarks_channel_idx').on(table.channelId, table.sortOrder),
    index('channel_bookmarks_workspace_idx').on(table.workspaceId),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Saved items                                                                */
/* -------------------------------------------------------------------------- */

/**
 * "Come back to this."
 *
 * One row per person per thing, and the thing is a message, a work item or a
 * document — the three that can be read. Exactly one of the three columns is
 * non-null, enforced by a check constraint rather than by convention, because
 * a saved item pointing at two things has no sensible way to render.
 *
 * `remindAt` is what separates this from a bookmark bar: saving something with
 * a time is the lightest possible reminder. When the time passes the server
 * delivers it once — a notification in the inbox — and stamps `remindedAt`, so a
 * reminder that has been delivered is not delivered again. Setting a new
 * `remindAt` clears the stamp.
 */
export const savedItems = pgTable(
  'saved_items',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    messageId: uuid('message_id').references(() => messages.id, { onDelete: 'cascade' }),
    workItemId: uuid('work_item_id').references(() => workItems.id, { onDelete: 'cascade' }),
    /** Documents are declared in `documents.ts`; no FK, to avoid a module cycle. */
    documentId: uuid('document_id'),

    /** A line to self. Not shown to anyone else; this whole row is private. */
    note: text('note'),
    remindAt: timestamp('remind_at', { withTimezone: true, mode: 'date' }),
    /** When the reminder was delivered. `NULL` while it is still to come. */
    remindedAt: timestamp('reminded_at', { withTimezone: true, mode: 'date' }),
    completedAt: timestamp('completed_at', { withTimezone: true, mode: 'date' }),
    ...timestamps(),
  },
  (table) => [
    check(
      'saved_items_single_target_ck',
      sql`(
        (${table.messageId} is not null)::int
        + (${table.workItemId} is not null)::int
        + (${table.documentId} is not null)::int
      ) = 1`,
    ),
    // The list a person actually reads: their own, not yet done, oldest first.
    index('saved_items_user_idx').on(table.workspaceId, table.userId, table.completedAt),
    uniqueIndex('saved_items_user_message_uq')
      .on(table.userId, table.messageId)
      .where(sql`${table.messageId} is not null`),
    uniqueIndex('saved_items_user_work_item_uq')
      .on(table.userId, table.workItemId)
      .where(sql`${table.workItemId} is not null`),
    uniqueIndex('saved_items_user_document_uq')
      .on(table.userId, table.documentId)
      .where(sql`${table.documentId} is not null`),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Scheduled messages                                                         */
/* -------------------------------------------------------------------------- */

/**
 * A message written now and posted later ("send later", up to 120 days out).
 *
 * The row holds what `message.send` needs and nothing derived: at the time it is
 * due the server calls that same procedure as the author, so a scheduled message
 * is checked against the rules of the moment it is *sent* — a channel archived
 * in the meantime, or a member removed from it, makes it fail visibly rather than
 * post where the author could no longer speak.
 *
 * Private to the author, like `saved_items`: row-level security scopes it to the
 * workspace, and the procedures scope it to the person.
 */
export const scheduledMessages = pgTable(
  'scheduled_messages',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    authorId: uuid('author_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    /** Set when the message is a reply in a thread. */
    replyToMessageId: uuid('reply_to_message_id').references((): AnyPgColumn => messages.id, {
      onDelete: 'cascade',
    }),

    body: text('body').notNull(),
    bodyRich: jsonb('body_rich').$type<Record<string, unknown>>(),
    mentions: jsonb('mentions').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),

    sendAt: timestamp('send_at', { withTimezone: true, mode: 'date' }).notNull(),
    status: scheduledMessageStatusEnum('status').notNull().default('pending'),
    /** When the current claim was taken; a stale `sending` row is retried. */
    claimedAt: timestamp('claimed_at', { withTimezone: true, mode: 'date' }),
    attempts: integer('attempts').notNull().default(0),
    sentMessageId: uuid('sent_message_id'),
    /** Why it did not send, in words the author can act on. */
    error: text('error'),
    ...timestamps(),
  },
  (table) => [
    // What the server's timer asks, every few seconds, across every workspace:
    // small because it holds only what has not finished.
    index('scheduled_messages_due_idx')
      .on(table.sendAt)
      .where(sql`${table.status} in ('pending', 'sending')`),
    // What a person's "Scheduled" list asks.
    index('scheduled_messages_author_idx').on(
      table.workspaceId,
      table.authorId,
      table.status,
      table.sendAt,
    ),
  ],
);

export type ScheduledMessage = typeof scheduledMessages.$inferSelect;
