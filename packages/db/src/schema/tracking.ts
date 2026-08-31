/**
 * Time tracking and file attachments.
 *
 * Attachments are polymorphic: the same uploaded object can hang off a work
 * item, a message, a document, a goal, a project, or a form submission. Storage
 * lives in S3/MinIO; this table is the metadata index and the permission anchor.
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
  uuid,
} from 'drizzle-orm/pg-core';

import { polymorphicId, primaryId, softDelete, timestamps } from './_shared.js';
import { attachmentEntityEnum, timeEntrySourceEnum } from './enums.js';
import { users, workspaces } from './identity.js';
import { projects } from './projects.js';
import { workItems } from './work-items.js';

/* -------------------------------------------------------------------------- */
/*  Time entries                                                               */
/* -------------------------------------------------------------------------- */

export const timeEntries = pgTable(
  'time_entries',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    workItemId: uuid('work_item_id')
      .notNull()
      .references(() => workItems.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    description: text('description'),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'date' }).notNull(),
    /** `NULL` while a timer is still running. */
    endedAt: timestamp('ended_at', { withTimezone: true, mode: 'date' }),
    /**
     * Materialised duration. Written when the timer stops (or immediately for a
     * manual entry) so timesheet aggregation never has to compute intervals.
     */
    durationSeconds: integer('duration_seconds').notNull().default(0),

    isBillable: boolean('is_billable').notNull().default(false),
    source: timeEntrySourceEnum('source').notNull().default('manual'),

    externalSource: text('external_source'),
    externalId: text('external_id'),

    ...timestamps(),
    ...softDelete(),
  },
  (table) => [
    index('time_entries_workspace_idx').on(table.workspaceId),
    index('time_entries_workspace_user_started_idx').on(
      table.workspaceId,
      table.userId,
      table.startedAt,
    ),
    index('time_entries_workspace_started_idx').on(table.workspaceId, table.startedAt),
    index('time_entries_project_idx').on(table.projectId),
    index('time_entries_work_item_idx').on(table.workItemId),
    index('time_entries_user_idx').on(table.userId),
    check(
      'time_entries_interval_ck',
      sql`${table.endedAt} IS NULL OR ${table.endedAt} >= ${table.startedAt}`,
    ),
    check('time_entries_duration_ck', sql`${table.durationSeconds} >= 0`),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Attachments                                                                */
/* -------------------------------------------------------------------------- */

export const attachments = pgTable(
  'attachments',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),

    /** Polymorphic owner — no FK; the owning table is chosen by `entity_type`. */
    entityType: attachmentEntityEnum('entity_type').notNull(),
    entityId: polymorphicId('entity_id').notNull(),

    /** Object key in the S3/MinIO bucket. Never a public URL. */
    storageKey: text('storage_key').notNull(),
    storageBucket: text('storage_bucket').notNull(),
    fileName: text('file_name').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    checksum: text('checksum'),
    /** Image/video dimensions and any extracted preview metadata. */
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),

    uploadedById: uuid('uploaded_by_id').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
    ...softDelete(),
  },
  (table) => [
    index('attachments_workspace_idx').on(table.workspaceId),
    index('attachments_entity_idx').on(table.entityType, table.entityId),
    index('attachments_workspace_entity_idx').on(table.workspaceId, table.entityId),
    index('attachments_uploaded_by_idx').on(table.uploadedById),
    index('attachments_storage_key_idx').on(table.storageBucket, table.storageKey),
    check('attachments_size_ck', sql`${table.sizeBytes} >= 0`),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Relations                                                                  */
/* -------------------------------------------------------------------------- */

export const timeEntriesRelations = relations(timeEntries, ({ one }) => ({
  workspace: one(workspaces, { fields: [timeEntries.workspaceId], references: [workspaces.id] }),
  project: one(projects, { fields: [timeEntries.projectId], references: [projects.id] }),
  workItem: one(workItems, { fields: [timeEntries.workItemId], references: [workItems.id] }),
  user: one(users, { fields: [timeEntries.userId], references: [users.id] }),
}));

export const attachmentsRelations = relations(attachments, ({ one }) => ({
  workspace: one(workspaces, { fields: [attachments.workspaceId], references: [workspaces.id] }),
  uploadedBy: one(users, { fields: [attachments.uploadedById], references: [users.id] }),
}));

/* -------------------------------------------------------------------------- */
/*  Inferred types                                                             */
/* -------------------------------------------------------------------------- */

export type TimeEntry = typeof timeEntries.$inferSelect;
export type NewTimeEntry = typeof timeEntries.$inferInsert;
export type Attachment = typeof attachments.$inferSelect;
export type NewAttachment = typeof attachments.$inferInsert;
export type AttachmentEntity = (typeof attachmentEntityEnum.enumValues)[number];
