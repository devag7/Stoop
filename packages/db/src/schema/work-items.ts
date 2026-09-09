/**
 * Work items — the unit of work. Sub-items are the same table via a
 * self-referencing `parent_id`; relations between peers live in
 * `work_item_relations`.
 */

import { relations, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  doublePrecision,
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
import { workItemPriorityEnum, workItemRelationTypeEnum } from './enums.js';
import { users, workspaces } from './identity.js';
import { cycles, estimatePoints, labels, modules, projects, states } from './projects.js';

export const workItems = pgTable(
  'work_items',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),

    /**
     * Sub-items are ordinary work items with a parent. One level is what the UI
     * exposes; the column allows deeper nesting for importers that need it.
     */
    parentId: uuid('parent_id').references((): AnyPgColumn => workItems.id, {
      onDelete: 'set null',
    }),

    /** Per-project counter; `<project.key>-<sequence>` is the human identifier. */
    sequence: integer('sequence').notNull(),

    title: text('title').notNull(),
    /** Plain-text mirror of `description_rich`, kept for search and AI context. */
    description: text('description'),
    /** TipTap/ProseMirror document. */
    descriptionRich: jsonb('description_rich').$type<Record<string, unknown>>(),

    stateId: uuid('state_id').references(() => states.id, { onDelete: 'restrict' }),
    priority: workItemPriorityEnum('priority').notNull().default('none'),

    cycleId: uuid('cycle_id').references(() => cycles.id, { onDelete: 'set null' }),
    estimatePointId: uuid('estimate_point_id').references(() => estimatePoints.id, {
      onDelete: 'set null',
    }),

    startDate: date('start_date'),
    targetDate: date('target_date'),
    completedAt: timestamp('completed_at', { withTimezone: true, mode: 'date' }),

    /** Fractional ordering inside a board column / list. */
    sortOrder: doublePrecision('sort_order').notNull().default(0),

    isDraft: boolean('is_draft').notNull().default(false),
    archivedAt: timestamp('archived_at', { withTimezone: true, mode: 'date' }),

    externalSource: text('external_source'),
    externalId: text('external_id'),

    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    updatedById: uuid('updated_by_id').references(() => users.id, { onDelete: 'set null' }),

    ...aiColumns(),
    searchTsv: searchTsvColumn(tsvExpression(['title', 'A'], ['description', 'B'])),

    ...timestamps(),
    ...softDelete(),
  },
  (table) => [
    uniqueIndex('work_items_project_sequence_uq').on(table.projectId, table.sequence),
    index('work_items_workspace_idx').on(table.workspaceId),
    // Hot paths: every board, list and table read is scoped to workspace first.
    index('work_items_workspace_project_state_idx').on(
      table.workspaceId,
      table.projectId,
      table.stateId,
    ),
    // The board, which is the default view: `workItem.list` sorts by
    // `sort_order` unless told otherwise, and until migration 0009 nothing
    // indexed it — so the one ordering nobody chooses was the one that sorted.
    index('work_items_workspace_project_sort_idx')
      .on(table.workspaceId, table.projectId, table.sortOrder)
      .where(sql`deleted_at IS NULL`),
    // Newest first. There was an index on updated_at and none on created_at.
    index('work_items_workspace_created_idx')
      .on(table.workspaceId, table.createdAt.desc())
      .where(sql`deleted_at IS NULL`),
    index('work_items_workspace_updated_idx').on(table.workspaceId, table.updatedAt),
    index('work_items_workspace_priority_idx').on(table.workspaceId, table.priority),
    index('work_items_workspace_target_date_idx').on(table.workspaceId, table.targetDate),
    index('work_items_project_idx').on(table.projectId),
    index('work_items_parent_idx').on(table.parentId),
    index('work_items_state_idx').on(table.stateId),
    index('work_items_cycle_idx').on(table.cycleId),
    index('work_items_estimate_point_idx').on(table.estimatePointId),
    index('work_items_created_by_idx').on(table.createdById),
    index('work_items_updated_by_idx').on(table.updatedById),
    index('work_items_external_idx').on(table.workspaceId, table.externalSource, table.externalId),
    index('work_items_search_tsv_idx').using('gin', table.searchTsv),
    index('work_items_embedding_idx').using('hnsw', table.embedding.op('vector_cosine_ops')),
    check(
      'work_items_parent_not_self_ck',
      sql`${table.parentId} IS NULL OR ${table.parentId} <> ${table.id}`,
    ),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Assignment, labelling, module membership                                   */
/* -------------------------------------------------------------------------- */

export const workItemAssignees = pgTable(
  'work_item_assignees',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    workItemId: uuid('work_item_id')
      .notNull()
      .references(() => workItems.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    assignedById: uuid('assigned_by_id').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('work_item_assignees_item_user_uq').on(table.workItemId, table.userId),
    index('work_item_assignees_workspace_idx').on(table.workspaceId),
    index('work_item_assignees_workspace_user_idx').on(table.workspaceId, table.userId),
    index('work_item_assignees_item_idx').on(table.workItemId),
    index('work_item_assignees_assigned_by_idx').on(table.assignedById),
  ],
);

export const workItemLabels = pgTable(
  'work_item_labels',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    workItemId: uuid('work_item_id')
      .notNull()
      .references(() => workItems.id, { onDelete: 'cascade' }),
    labelId: uuid('label_id')
      .notNull()
      .references(() => labels.id, { onDelete: 'cascade' }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('work_item_labels_item_label_uq').on(table.workItemId, table.labelId),
    index('work_item_labels_workspace_idx').on(table.workspaceId),
    index('work_item_labels_item_idx').on(table.workItemId),
    index('work_item_labels_label_idx').on(table.labelId),
  ],
);

/** A work item can belong to several modules (epics); it belongs to one cycle. */
export const workItemModules = pgTable(
  'work_item_modules',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    workItemId: uuid('work_item_id')
      .notNull()
      .references(() => workItems.id, { onDelete: 'cascade' }),
    moduleId: uuid('module_id')
      .notNull()
      .references(() => modules.id, { onDelete: 'cascade' }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('work_item_modules_item_module_uq').on(table.workItemId, table.moduleId),
    index('work_item_modules_workspace_idx').on(table.workspaceId),
    index('work_item_modules_item_idx').on(table.workItemId),
    index('work_item_modules_module_idx').on(table.moduleId),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Relations between work items                                               */
/* -------------------------------------------------------------------------- */

/**
 * Peer relations. `blocks`/`blocked_by` are stored as written by the caller and
 * the API layer maintains the mirrored row, so a read from either side is a
 * single index lookup rather than a UNION.
 */
export const workItemRelations = pgTable(
  'work_item_relations',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    sourceId: uuid('source_id')
      .notNull()
      .references(() => workItems.id, { onDelete: 'cascade' }),
    targetId: uuid('target_id')
      .notNull()
      .references(() => workItems.id, { onDelete: 'cascade' }),
    relationType: workItemRelationTypeEnum('relation_type').notNull(),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('work_item_relations_triple_uq').on(
      table.sourceId,
      table.targetId,
      table.relationType,
    ),
    index('work_item_relations_workspace_idx').on(table.workspaceId),
    index('work_item_relations_source_idx').on(table.sourceId),
    index('work_item_relations_target_idx').on(table.targetId),
    index('work_item_relations_created_by_idx').on(table.createdById),
    check('work_item_relations_no_self_ck', sql`${table.sourceId} <> ${table.targetId}`),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Relations (drizzle query API)                                              */
/* -------------------------------------------------------------------------- */

export const workItemsRelations = relations(workItems, ({ one, many }) => ({
  workspace: one(workspaces, { fields: [workItems.workspaceId], references: [workspaces.id] }),
  project: one(projects, { fields: [workItems.projectId], references: [projects.id] }),
  parent: one(workItems, {
    relationName: 'workItemSubItems',
    fields: [workItems.parentId],
    references: [workItems.id],
  }),
  subItems: many(workItems, { relationName: 'workItemSubItems' }),
  state: one(states, { fields: [workItems.stateId], references: [states.id] }),
  cycle: one(cycles, { fields: [workItems.cycleId], references: [cycles.id] }),
  estimatePoint: one(estimatePoints, {
    fields: [workItems.estimatePointId],
    references: [estimatePoints.id],
  }),
  createdBy: one(users, { fields: [workItems.createdById], references: [users.id] }),
  assignees: many(workItemAssignees),
  labels: many(workItemLabels),
  modules: many(workItemModules),
}));

export const workItemAssigneesRelations = relations(workItemAssignees, ({ one }) => ({
  workItem: one(workItems, { fields: [workItemAssignees.workItemId], references: [workItems.id] }),
  user: one(users, { fields: [workItemAssignees.userId], references: [users.id] }),
}));

export const workItemLabelsRelations = relations(workItemLabels, ({ one }) => ({
  workItem: one(workItems, { fields: [workItemLabels.workItemId], references: [workItems.id] }),
  label: one(labels, { fields: [workItemLabels.labelId], references: [labels.id] }),
}));

export const workItemModulesRelations = relations(workItemModules, ({ one }) => ({
  workItem: one(workItems, { fields: [workItemModules.workItemId], references: [workItems.id] }),
  module: one(modules, { fields: [workItemModules.moduleId], references: [modules.id] }),
}));

export const workItemRelationsRelations = relations(workItemRelations, ({ one }) => ({
  source: one(workItems, {
    fields: [workItemRelations.sourceId],
    references: [workItems.id],
  }),
  target: one(workItems, {
    fields: [workItemRelations.targetId],
    references: [workItems.id],
  }),
}));

/* -------------------------------------------------------------------------- */
/*  Inferred types                                                             */
/* -------------------------------------------------------------------------- */

export type WorkItem = typeof workItems.$inferSelect;
export type NewWorkItem = typeof workItems.$inferInsert;
export type WorkItemAssignee = typeof workItemAssignees.$inferSelect;
export type NewWorkItemAssignee = typeof workItemAssignees.$inferInsert;
export type WorkItemLabel = typeof workItemLabels.$inferSelect;
export type NewWorkItemLabel = typeof workItemLabels.$inferInsert;
export type WorkItemModule = typeof workItemModules.$inferSelect;
export type NewWorkItemModule = typeof workItemModules.$inferInsert;
export type WorkItemRelation = typeof workItemRelations.$inferSelect;
export type NewWorkItemRelation = typeof workItemRelations.$inferInsert;
export type WorkItemPriority = (typeof workItemPriorityEnum.enumValues)[number];
export type WorkItemRelationType = (typeof workItemRelationTypeEnum.enumValues)[number];
