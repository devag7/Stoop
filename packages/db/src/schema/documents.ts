/**
 * Collaborative documents (Yjs) and the bidirectional link graph.
 *
 * `ydoc_state` is the authoritative CRDT state — the binary Yjs update the
 * Hocuspocus server persists. `plaintext` is a lossy mirror written on debounce
 * by the same persistence hook; it exists so Postgres FTS, the embedding
 * pipeline, and AI context have something to read. Never reconstruct a document
 * from `plaintext`.
 */

import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';

import {
  aiColumns,
  bytea,
  polymorphicId,
  primaryId,
  searchTsvColumn,
  softDelete,
  timestamps,
  tsvExpression,
} from './_shared.js';
import { linkTargetTypeEnum } from './enums.js';
import { users, workspaces } from './identity.js';
import { projects } from './projects.js';

export const documents = pgTable(
  'documents',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    /** `NULL` = a workspace-level wiki page rather than a project document. */
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    /** Documents nest into a tree, like a wiki sidebar. */
    parentId: uuid('parent_id').references((): AnyPgColumn => documents.id, {
      onDelete: 'set null',
    }),

    title: text('title').notNull().default('Untitled'),
    icon: text('icon'),
    coverUrl: text('cover_url'),

    /** Authoritative Yjs state vector + updates, as a single merged binary blob. */
    ydocState: bytea('ydoc_state'),
    /** Monotonic counter bumped on every persisted Yjs snapshot. */
    ydocVersion: integer('ydoc_version').notNull().default(0),
    /** Lossy plain-text mirror for search / embeddings. Regenerated, never edited. */
    plaintext: text('plaintext'),

    sortOrder: doublePrecision('sort_order').notNull().default(0),
    isTemplate: boolean('is_template').notNull().default(false),
    /** Published to a public URL (guest/client portal). */
    publishedAt: timestamp('published_at', { withTimezone: true, mode: 'date' }),
    publicSlug: text('public_slug'),
    archivedAt: timestamp('archived_at', { withTimezone: true, mode: 'date' }),

    externalSource: text('external_source'),
    externalId: text('external_id'),

    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    lastEditedById: uuid('last_edited_by_id').references(() => users.id, { onDelete: 'set null' }),
    lastEditedAt: timestamp('last_edited_at', { withTimezone: true, mode: 'date' }),

    ...aiColumns(),
    searchTsv: searchTsvColumn(tsvExpression(['title', 'A'], ['plaintext', 'B'])),

    ...timestamps(),
    ...softDelete(),
  },
  (table) => [
    uniqueIndex('documents_public_slug_uq').on(table.publicSlug),
    index('documents_workspace_idx').on(table.workspaceId),
    index('documents_workspace_updated_idx').on(table.workspaceId, table.updatedAt),
    index('documents_workspace_project_idx').on(table.workspaceId, table.projectId),
    index('documents_project_idx').on(table.projectId),
    index('documents_parent_idx').on(table.parentId),
    index('documents_created_by_idx').on(table.createdById),
    index('documents_last_edited_by_idx').on(table.lastEditedById),
    index('documents_external_idx').on(table.workspaceId, table.externalSource, table.externalId),
    index('documents_search_tsv_idx').using('gin', table.searchTsv),
    index('documents_embedding_idx').using('hnsw', table.embedding.op('vector_cosine_ops')),
    check(
      'documents_parent_not_self_ck',
      sql`${table.parentId} IS NULL OR ${table.parentId} <> ${table.id}`,
    ),
  ],
);

/**
 * Bidirectional link from a document to anything else in the graph.
 *
 * The row is written once, from the document side. Backlinks are a read of this
 * table by `(target_type, target_id)` — which is why that index is not optional.
 * `target_id` is polymorphic and therefore unconstrained by a foreign key;
 * dangling links are pruned by the same reconciliation job as custom field values.
 */
export const documentLinks = pgTable(
  'document_links',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    targetType: linkTargetTypeEnum('target_type').notNull(),
    targetId: polymorphicId('target_id').notNull(),
    /** Surrounding text captured at link time, for backlink previews. */
    context: text('context'),
    /** Anchor / block id inside the Yjs document, when the link is inline. */
    anchor: jsonb('anchor').$type<Record<string, unknown>>(),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('document_links_document_target_uq').on(
      table.documentId,
      table.targetType,
      table.targetId,
    ),
    index('document_links_workspace_idx').on(table.workspaceId),
    index('document_links_document_idx').on(table.documentId),
    // The backlink read.
    index('document_links_target_idx').on(table.targetType, table.targetId),
    index('document_links_workspace_target_idx').on(table.workspaceId, table.targetId),
    index('document_links_created_by_idx').on(table.createdById),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Relations                                                                  */
/* -------------------------------------------------------------------------- */

export const documentsRelations = relations(documents, ({ one, many }) => ({
  workspace: one(workspaces, { fields: [documents.workspaceId], references: [workspaces.id] }),
  project: one(projects, { fields: [documents.projectId], references: [projects.id] }),
  parent: one(documents, {
    relationName: 'documentTree',
    fields: [documents.parentId],
    references: [documents.id],
  }),
  children: many(documents, { relationName: 'documentTree' }),
  links: many(documentLinks),
  createdBy: one(users, { fields: [documents.createdById], references: [users.id] }),
}));

export const documentLinksRelations = relations(documentLinks, ({ one }) => ({
  document: one(documents, { fields: [documentLinks.documentId], references: [documents.id] }),
}));

/* -------------------------------------------------------------------------- */
/*  Inferred types                                                             */
/* -------------------------------------------------------------------------- */

export type Document = typeof documents.$inferSelect;
export type NewDocument = typeof documents.$inferInsert;
export type DocumentLink = typeof documentLinks.$inferSelect;
export type NewDocumentLink = typeof documentLinks.$inferInsert;
export type LinkTargetType = (typeof linkTargetTypeEnum.enumValues)[number];
