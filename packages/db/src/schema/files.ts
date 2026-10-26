/**
 * File attachments.
 *
 * Polymorphic: the same uploaded object can hang off a message or a document.
 * Storage lives in S3/MinIO/R2; this table is the metadata index and the
 * permission anchor.
 */

import { relations, sql } from 'drizzle-orm';
import { bigint, check, index, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';

import { polymorphicId, primaryId, softDelete, timestamps } from './_shared.js';
import { attachmentEntityEnum } from './enums.js';
import { users, workspaces } from './identity.js';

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

export const attachmentsRelations = relations(attachments, ({ one }) => ({
  workspace: one(workspaces, { fields: [attachments.workspaceId], references: [workspaces.id] }),
  uploadedBy: one(users, { fields: [attachments.uploadedById], references: [users.id] }),
}));

export type Attachment = typeof attachments.$inferSelect;
export type NewAttachment = typeof attachments.$inferInsert;
export type AttachmentEntity = (typeof attachmentEntityEnum.enumValues)[number];
