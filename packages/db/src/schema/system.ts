/**
 * Platform plumbing: the unified inbox, the activity feed, outbound webhooks,
 * and API tokens.
 *
 * `notifications` is deliberately one table across chat mentions, assignments
 * and review requests — the unified inbox is a read of this table ordered by
 * `created_at`, not a merge of three sources at query time.
 */

import { relations, sql } from 'drizzle-orm';
import {
  bigint,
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

import { polymorphicId, primaryId, timestamps } from './_shared.js';
import { actorTypeEnum, entityTypeEnum, notificationTypeEnum, workspaceRoleEnum } from './enums.js';
import { users, workspaces } from './identity.js';
import { projects } from './projects.js';

/* -------------------------------------------------------------------------- */
/*  Notifications — the unified inbox                                          */
/* -------------------------------------------------------------------------- */

export const notifications = pgTable(
  'notifications',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    /** Recipient. */
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Who caused it. `NULL` for system/scheduled events. */
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    actorType: actorTypeEnum('actor_type').notNull().default('user'),

    type: notificationTypeEnum('type').notNull(),
    /** What it is about — polymorphic, no FK. */
    entityType: entityTypeEnum('entity_type').notNull(),
    entityId: polymorphicId('entity_id').notNull(),

    title: text('title').notNull(),
    body: text('body'),
    /** In-app deep link, resolved by the web router. */
    url: text('url'),
    /** Extra render payload: old/new state, emoji, snippet. */
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),

    readAt: timestamp('read_at', { withTimezone: true, mode: 'date' }),
    archivedAt: timestamp('archived_at', { withTimezone: true, mode: 'date' }),
    snoozedUntil: timestamp('snoozed_until', { withTimezone: true, mode: 'date' }),
    emailSentAt: timestamp('email_sent_at', { withTimezone: true, mode: 'date' }),

    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    // The inbox query: one user's workspace notifications, newest first.
    index('notifications_workspace_user_created_idx').on(
      table.workspaceId,
      table.userId,
      table.createdAt,
    ),
    // The unread badge.
    index('notifications_user_unread_idx')
      .on(table.userId, table.createdAt)
      .where(sql`read_at IS NULL AND archived_at IS NULL`),
    index('notifications_workspace_idx').on(table.workspaceId),
    index('notifications_user_idx').on(table.userId),
    index('notifications_actor_idx').on(table.actorId),
    index('notifications_entity_idx').on(table.entityType, table.entityId),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Activity log                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Append-only change feed. One row per field change, which is what makes a work
 * item's history renderable without diffing snapshots.
 */
export const activityLog = pgTable(
  'activity_log',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'cascade' }),

    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    actorType: actorTypeEnum('actor_type').notNull().default('user'),

    entityType: entityTypeEnum('entity_type').notNull(),
    entityId: polymorphicId('entity_id').notNull(),

    /** Verb in `<entity>.<action>` form, e.g. `work_item.state_changed`. */
    action: text('action').notNull(),
    /** Column that changed, when the action is a field update. */
    field: text('field'),
    oldValue: jsonb('old_value'),
    newValue: jsonb('new_value'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),

    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    index('activity_log_entity_created_idx').on(table.entityType, table.entityId, table.createdAt),
    index('activity_log_workspace_created_idx').on(table.workspaceId, table.createdAt),
    index('activity_log_workspace_idx').on(table.workspaceId),
    index('activity_log_project_created_idx').on(table.projectId, table.createdAt),
    index('activity_log_actor_idx').on(table.actorId),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Webhooks                                                                   */
/* -------------------------------------------------------------------------- */

export const webhooks = pgTable(
  'webhooks',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'cascade' }),

    name: text('name').notNull(),
    url: text('url').notNull(),
    /** Event names, e.g. `["work_item.created", "cycle.completed"]`. */
    events: jsonb('events').$type<string[]>().notNull().default([]),
    /** HMAC signing secret, stored encrypted by the API layer before write. */
    secret: text('secret').notNull(),

    isActive: boolean('is_active').notNull().default(true),
    lastDeliveryAt: timestamp('last_delivery_at', { withTimezone: true, mode: 'date' }),
    lastResponseStatus: integer('last_response_status'),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    /** Set when the delivery worker gives up; requires a manual re-enable. */
    disabledAt: timestamp('disabled_at', { withTimezone: true, mode: 'date' }),

    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
  },
  (table) => [
    index('webhooks_workspace_idx').on(table.workspaceId),
    index('webhooks_workspace_active_idx').on(table.workspaceId, table.isActive),
    index('webhooks_project_idx').on(table.projectId),
    index('webhooks_created_by_idx').on(table.createdById),
    index('webhooks_events_idx').using('gin', table.events),
  ],
);

/* -------------------------------------------------------------------------- */
/*  API tokens                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Personal access tokens — also the stdio MCP transport's credential.
 * Only the hash is stored; `prefix` exists so a leaked token can be identified
 * in a log without being reconstructable.
 */
export const apiTokens = pgTable(
  'api_tokens',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    name: text('name').notNull(),
    /** SHA-256 of the presented token. */
    tokenHash: text('token_hash').notNull(),
    /** First 8 characters of the token, e.g. `swk_live`. */
    prefix: text('prefix').notNull(),

    /**
     * Capability narrowing *within* the user's own permissions. A token can
     * never grant more than its owner has — it can only grant less.
     */
    scopes: jsonb('scopes').$type<string[]>().notNull().default([]),
    /** Ceiling on the effective role for requests made with this token. */
    maxRole: workspaceRoleEnum('max_role'),

    lastUsedAt: timestamp('last_used_at', { withTimezone: true, mode: 'date' }),
    lastUsedIpHash: text('last_used_ip_hash'),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }),
    revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'date' }),

    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('api_tokens_hash_uq').on(table.tokenHash),
    index('api_tokens_workspace_idx').on(table.workspaceId),
    index('api_tokens_workspace_user_idx').on(table.workspaceId, table.userId),
    index('api_tokens_user_idx').on(table.userId),
    index('api_tokens_created_by_idx').on(table.createdById),
    index('api_tokens_prefix_idx').on(table.prefix),
    check(
      'api_tokens_expiry_ck',
      sql`${table.expiresAt} IS NULL OR ${table.expiresAt} > ${table.createdAt}`,
    ),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Relations                                                                  */
/* -------------------------------------------------------------------------- */

export const notificationsRelations = relations(notifications, ({ one }) => ({
  workspace: one(workspaces, { fields: [notifications.workspaceId], references: [workspaces.id] }),
  user: one(users, { fields: [notifications.userId], references: [users.id] }),
}));

export const activityLogRelations = relations(activityLog, ({ one }) => ({
  workspace: one(workspaces, { fields: [activityLog.workspaceId], references: [workspaces.id] }),
  project: one(projects, { fields: [activityLog.projectId], references: [projects.id] }),
  actor: one(users, { fields: [activityLog.actorId], references: [users.id] }),
}));

export const webhooksRelations = relations(webhooks, ({ one }) => ({
  workspace: one(workspaces, { fields: [webhooks.workspaceId], references: [workspaces.id] }),
  project: one(projects, { fields: [webhooks.projectId], references: [projects.id] }),
}));

export const apiTokensRelations = relations(apiTokens, ({ one }) => ({
  workspace: one(workspaces, { fields: [apiTokens.workspaceId], references: [workspaces.id] }),
  user: one(users, { fields: [apiTokens.userId], references: [users.id] }),
}));

/* -------------------------------------------------------------------------- */
/*  Write ordering                                                             */
/* -------------------------------------------------------------------------- */

/**
 * One counter per workspace, bumped by every mutation that emits an event.
 *
 * This is what makes "a client never sees a stale read after its own write"
 * true rather than aspirational (docs/PROJECT.md §11). A client records the
 * highest `seq` it has applied; a live event at or below it is the echo of its
 * own optimistic update and is dropped, and a query result that observed a
 * lower one is stale and is refetched instead of rendered.
 *
 * ## Why a row and not a sequence
 *
 * `nextval()` is deliberately non-transactional: it does not lock, it leaves
 * gaps on rollback, and — the part that matters — two transactions can take 4
 * and 5 and then commit in the other order. A subscriber that trusted the
 * numbering would apply them backwards. Updating a row instead takes a lock
 * that Postgres holds until commit, so the order of these numbers is the order
 * the writes actually became visible. That is the entire property being bought.
 *
 * ## What it costs
 *
 * Writes within one workspace serialise on this row. For the 5–200 person teams
 * this product is for, that is single-digit writes per second against a
 * single-row update, and the counter is bumped as late in the transaction as
 * possible so the lock is held for the shortest time it can be. It is still the
 * first thing to measure if a workspace ever feels slow under concurrent
 * writing, and the first thing an import should be checked against.
 *
 * ## Why its own table
 *
 * A column on `workspaces` would put this update in the path of every foreign
 * key check against the workspace row, on a table that is read constantly and
 * written almost never.
 */
export const workspaceEventSeq = pgTable('workspace_event_seq', {
  workspaceId: uuid('workspace_id')
    .primaryKey()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  /**
   * `bigint`, read as a JS number.
   *
   * `Number.MAX_SAFE_INTEGER` is 9e15. At a thousand writes a second a
   * workspace reaches it in roughly three hundred thousand years, and the
   * alternative — a bigint on the wire — would need every client to handle it.
   */
  seq: bigint('seq', { mode: 'number' }).notNull().default(0),
});

/* -------------------------------------------------------------------------- */
/*  Inferred types                                                             */
/* -------------------------------------------------------------------------- */

export type Notification = typeof notifications.$inferSelect;
export type NewNotification = typeof notifications.$inferInsert;
export type ActivityLogEntry = typeof activityLog.$inferSelect;
export type NewActivityLogEntry = typeof activityLog.$inferInsert;
export type Webhook = typeof webhooks.$inferSelect;
export type NewWebhook = typeof webhooks.$inferInsert;
export type ApiToken = typeof apiTokens.$inferSelect;
export type NewApiToken = typeof apiTokens.$inferInsert;
export type NotificationType = (typeof notificationTypeEnum.enumValues)[number];
export type EntityType = (typeof entityTypeEnum.enumValues)[number];
export type ActorType = (typeof actorTypeEnum.enumValues)[number];
export type WorkspaceEventSeq = typeof workspaceEventSeq.$inferSelect;
