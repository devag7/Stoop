/**
 * Projects and the containers that organise work inside them: workflow states,
 * cycles (sprints), modules (epics), labels, estimates, and saved views.
 *
 * Shape modelled after the conclusions Plane reached about this domain — cycles,
 * modules, states, estimates, views — rewritten here with SprintWire's own
 * naming, keys, and constraints.
 */

import { relations } from 'drizzle-orm';
import {
  boolean,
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
import {
  cycleStatusEnum,
  estimateTypeEnum,
  moduleStatusEnum,
  projectRoleEnum,
  projectStatusEnum,
  projectVisibilityEnum,
  stateGroupEnum,
  viewLayoutEnum,
} from './enums.js';
import { teams, users, workspaces } from './identity.js';

/* -------------------------------------------------------------------------- */
/*  Projects                                                                   */
/* -------------------------------------------------------------------------- */

export const projects = pgTable(
  'projects',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    teamId: uuid('team_id').references(() => teams.id, { onDelete: 'set null' }),

    name: text('name').notNull(),
    /** Short human key used to build work item identifiers, e.g. `ENG` -> `ENG-42`. */
    key: text('key').notNull(),
    description: text('description'),
    icon: text('icon'),
    color: text('color'),
    coverUrl: text('cover_url'),

    status: projectStatusEnum('status').notNull().default('in_progress'),
    visibility: projectVisibilityEnum('visibility').notNull().default('workspace'),

    leadId: uuid('lead_id').references(() => users.id, { onDelete: 'set null' }),
    defaultAssigneeId: uuid('default_assignee_id').references(() => users.id, {
      onDelete: 'set null',
    }),

    startDate: date('start_date'),
    targetDate: date('target_date'),

    /** Monotonic counter behind `<key>-<n>` identifiers. Bumped transactionally. */
    workItemSequence: integer('work_item_sequence').notNull().default(0),

    sortOrder: doublePrecision('sort_order').notNull().default(0),
    archivedAt: timestamp('archived_at', { withTimezone: true, mode: 'date' }),

    /** Importer provenance — keeps re-imports idempotent (see PROJECT.md §9). */
    externalSource: text('external_source'),
    externalId: text('external_id'),

    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),

    ...aiColumns(),
    searchTsv: searchTsvColumn(tsvExpression(['name', 'A'], ['description', 'B'])),

    ...timestamps(),
    ...softDelete(),
  },
  (table) => [
    uniqueIndex('projects_workspace_key_uq').on(table.workspaceId, table.key),
    index('projects_workspace_idx').on(table.workspaceId),
    index('projects_workspace_status_idx').on(table.workspaceId, table.status),
    index('projects_workspace_archived_idx').on(table.workspaceId, table.archivedAt),
    index('projects_team_idx').on(table.teamId),
    index('projects_lead_idx').on(table.leadId),
    index('projects_default_assignee_idx').on(table.defaultAssigneeId),
    index('projects_created_by_idx').on(table.createdById),
    index('projects_external_idx').on(table.workspaceId, table.externalSource, table.externalId),
    index('projects_search_tsv_idx').using('gin', table.searchTsv),
    index('projects_embedding_idx').using(
      'hnsw',
      table.embedding.op('vector_cosine_ops'),
    ),
  ],
);

/** Explicit project membership. Required for `visibility = 'private'` projects. */
export const projectMembers = pgTable(
  'project_members',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: projectRoleEnum('role').notNull().default('member'),
    sortOrder: doublePrecision('sort_order').notNull().default(0),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('project_members_project_user_uq').on(table.projectId, table.userId),
    index('project_members_workspace_idx').on(table.workspaceId),
    index('project_members_project_idx').on(table.projectId),
    index('project_members_user_idx').on(table.userId),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Workflow states                                                            */
/* -------------------------------------------------------------------------- */

export const states = pgTable(
  'states',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    color: text('color').notNull().default('#6b7280'),
    /** Semantic grouping — drives board columns, burndown, and "is it done?". */
    group: stateGroupEnum('state_group').notNull(),
    /** Position within its group. Fractional so a reorder writes one row. */
    position: doublePrecision('position').notNull().default(0),
    isDefault: boolean('is_default').notNull().default(false),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('states_project_name_uq').on(table.projectId, table.name),
    index('states_workspace_idx').on(table.workspaceId),
    index('states_project_idx').on(table.projectId),
    index('states_project_group_position_idx').on(table.projectId, table.group, table.position),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Cycles (sprints)                                                           */
/* -------------------------------------------------------------------------- */

export const cycles = pgTable(
  'cycles',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    startDate: date('start_date'),
    endDate: date('end_date'),
    status: cycleStatusEnum('status').notNull().default('draft'),
    ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'set null' }),
    /** Frozen scope/velocity numbers written once when the cycle completes. */
    completionSnapshot: jsonb('completion_snapshot').$type<Record<string, unknown>>(),
    completedAt: timestamp('completed_at', { withTimezone: true, mode: 'date' }),
    sortOrder: doublePrecision('sort_order').notNull().default(0),
    externalSource: text('external_source'),
    externalId: text('external_id'),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
    ...softDelete(),
  },
  (table) => [
    uniqueIndex('cycles_project_name_uq').on(table.projectId, table.name),
    index('cycles_workspace_idx').on(table.workspaceId),
    index('cycles_project_idx').on(table.projectId),
    index('cycles_project_status_idx').on(table.projectId, table.status),
    index('cycles_workspace_dates_idx').on(table.workspaceId, table.startDate, table.endDate),
    index('cycles_owner_idx').on(table.ownerId),
    index('cycles_created_by_idx').on(table.createdById),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Modules (epics)                                                            */
/* -------------------------------------------------------------------------- */

export const modules = pgTable(
  'modules',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    status: moduleStatusEnum('status').notNull().default('backlog'),
    startDate: date('start_date'),
    targetDate: date('target_date'),
    leadId: uuid('lead_id').references(() => users.id, { onDelete: 'set null' }),
    sortOrder: doublePrecision('sort_order').notNull().default(0),
    completedAt: timestamp('completed_at', { withTimezone: true, mode: 'date' }),
    externalSource: text('external_source'),
    externalId: text('external_id'),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
    ...softDelete(),
  },
  (table) => [
    uniqueIndex('modules_project_name_uq').on(table.projectId, table.name),
    index('modules_workspace_idx').on(table.workspaceId),
    index('modules_project_idx').on(table.projectId),
    index('modules_project_status_idx').on(table.projectId, table.status),
    index('modules_lead_idx').on(table.leadId),
    index('modules_created_by_idx').on(table.createdById),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Labels                                                                     */
/* -------------------------------------------------------------------------- */

/** `project_id IS NULL` means the label is shared across the whole workspace. */
export const labels = pgTable(
  'labels',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    color: text('color').notNull().default('#6b7280'),
    sortOrder: doublePrecision('sort_order').notNull().default(0),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('labels_project_name_uq').on(table.projectId, table.name),
    index('labels_workspace_idx').on(table.workspaceId),
    index('labels_workspace_name_idx').on(table.workspaceId, table.name),
    index('labels_project_idx').on(table.projectId),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Estimates                                                                  */
/* -------------------------------------------------------------------------- */

export const estimates = pgTable(
  'estimates',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    type: estimateTypeEnum('type').notNull().default('points'),
    isActive: boolean('is_active').notNull().default(false),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('estimates_project_name_uq').on(table.projectId, table.name),
    index('estimates_workspace_idx').on(table.workspaceId),
    index('estimates_project_idx').on(table.projectId),
    index('estimates_project_active_idx').on(table.projectId, table.isActive),
  ],
);

/** One selectable point on an estimate scale, e.g. key 3 -> value "5" (points). */
export const estimatePoints = pgTable(
  'estimate_points',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    estimateId: uuid('estimate_id')
      .notNull()
      .references(() => estimates.id, { onDelete: 'cascade' }),
    /** Stable ordinal used by importers and analytics; independent of display value. */
    key: integer('key').notNull(),
    value: text('value').notNull(),
    /** Numeric weight for velocity math — hours for `time`, points for `points`. */
    weight: doublePrecision('weight').notNull().default(0),
    position: doublePrecision('position').notNull().default(0),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('estimate_points_estimate_key_uq').on(table.estimateId, table.key),
    index('estimate_points_workspace_idx').on(table.workspaceId),
    index('estimate_points_estimate_idx').on(table.estimateId),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Saved views                                                                */
/* -------------------------------------------------------------------------- */

/** Filter spec persisted by a saved view. Mirrored by a Zod schema in `@sprintwire/api`. */
export interface ViewFilterSpec {
  stateIds?: string[];
  stateGroups?: string[];
  assigneeIds?: string[];
  labelIds?: string[];
  cycleIds?: string[];
  moduleIds?: string[];
  priorities?: string[];
  createdById?: string[];
  startDate?: { from?: string; to?: string };
  targetDate?: { from?: string; to?: string };
  customFields?: Record<string, unknown>;
  text?: string;
  [key: string]: unknown;
}

export interface ViewDisplaySpec {
  groupBy?: string;
  subGroupBy?: string;
  orderBy?: string;
  direction?: 'asc' | 'desc';
  showSubItems?: boolean;
  showEmptyGroups?: boolean;
  visibleProperties?: string[];
  [key: string]: unknown;
}

export const views = pgTable(
  'views',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    /** `NULL` = a workspace-wide view spanning every project the caller can read. */
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'cascade' }),
    ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    description: text('description'),
    icon: text('icon'),
    layout: viewLayoutEnum('layout').notNull().default('board'),
    filters: jsonb('filters').$type<ViewFilterSpec>().notNull().default({}),
    display: jsonb('display').$type<ViewDisplaySpec>().notNull().default({}),
    /** Visible to every member of the scope, rather than only its owner. */
    isShared: boolean('is_shared').notNull().default(false),
    isDefault: boolean('is_default').notNull().default(false),
    sortOrder: doublePrecision('sort_order').notNull().default(0),
    ...timestamps(),
    ...softDelete(),
  },
  (table) => [
    index('views_workspace_idx').on(table.workspaceId),
    index('views_workspace_shared_idx').on(table.workspaceId, table.isShared),
    index('views_project_idx').on(table.projectId),
    index('views_owner_idx').on(table.ownerId),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Relations                                                                  */
/* -------------------------------------------------------------------------- */

export const projectsRelations = relations(projects, ({ one, many }) => ({
  workspace: one(workspaces, { fields: [projects.workspaceId], references: [workspaces.id] }),
  team: one(teams, { fields: [projects.teamId], references: [teams.id] }),
  lead: one(users, { fields: [projects.leadId], references: [users.id] }),
  members: many(projectMembers),
  states: many(states),
  cycles: many(cycles),
  modules: many(modules),
  labels: many(labels),
  estimates: many(estimates),
  views: many(views),
}));

export const projectMembersRelations = relations(projectMembers, ({ one }) => ({
  project: one(projects, { fields: [projectMembers.projectId], references: [projects.id] }),
  user: one(users, { fields: [projectMembers.userId], references: [users.id] }),
}));

export const statesRelations = relations(states, ({ one }) => ({
  project: one(projects, { fields: [states.projectId], references: [projects.id] }),
}));

export const cyclesRelations = relations(cycles, ({ one }) => ({
  project: one(projects, { fields: [cycles.projectId], references: [projects.id] }),
  owner: one(users, { fields: [cycles.ownerId], references: [users.id] }),
}));

export const modulesRelations = relations(modules, ({ one }) => ({
  project: one(projects, { fields: [modules.projectId], references: [projects.id] }),
  lead: one(users, { fields: [modules.leadId], references: [users.id] }),
}));

export const labelsRelations = relations(labels, ({ one }) => ({
  project: one(projects, { fields: [labels.projectId], references: [projects.id] }),
}));

export const estimatesRelations = relations(estimates, ({ one, many }) => ({
  project: one(projects, { fields: [estimates.projectId], references: [projects.id] }),
  points: many(estimatePoints),
}));

export const estimatePointsRelations = relations(estimatePoints, ({ one }) => ({
  estimate: one(estimates, { fields: [estimatePoints.estimateId], references: [estimates.id] }),
}));

export const viewsRelations = relations(views, ({ one }) => ({
  project: one(projects, { fields: [views.projectId], references: [projects.id] }),
  owner: one(users, { fields: [views.ownerId], references: [users.id] }),
}));

/* -------------------------------------------------------------------------- */
/*  Inferred types                                                             */
/* -------------------------------------------------------------------------- */

export type Project = typeof projects.$inferSelect;
export type NewProject = typeof projects.$inferInsert;
export type ProjectMember = typeof projectMembers.$inferSelect;
export type NewProjectMember = typeof projectMembers.$inferInsert;
export type State = typeof states.$inferSelect;
export type NewState = typeof states.$inferInsert;
export type Cycle = typeof cycles.$inferSelect;
export type NewCycle = typeof cycles.$inferInsert;
export type Module = typeof modules.$inferSelect;
export type NewModule = typeof modules.$inferInsert;
export type Label = typeof labels.$inferSelect;
export type NewLabel = typeof labels.$inferInsert;
export type Estimate = typeof estimates.$inferSelect;
export type NewEstimate = typeof estimates.$inferInsert;
export type EstimatePoint = typeof estimatePoints.$inferSelect;
export type NewEstimatePoint = typeof estimatePoints.$inferInsert;
export type View = typeof views.$inferSelect;
export type NewView = typeof views.$inferInsert;
export type StateGroup = (typeof stateGroupEnum.enumValues)[number];
export type ViewLayout = (typeof viewLayoutEnum.enumValues)[number];
