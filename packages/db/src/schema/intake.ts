/**
 * Intake (triage queue) and the automation rules engine.
 *
 * An intake item is a proposal for work that has not been accepted into a
 * project yet — from a public form, an inbound email, a chat message, or the
 * API. Accepting one creates a work item and keeps the provenance link.
 */

import { relations } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

import { primaryId, softDelete, timestamps } from './_shared.js';
import { intakeSourceEnum, intakeStatusEnum, runStatusEnum } from './enums.js';
import { users, workspaces } from './identity.js';
import { projects } from './projects.js';
import { workItems } from './work-items.js';

/* -------------------------------------------------------------------------- */
/*  Intake / triage                                                            */
/* -------------------------------------------------------------------------- */

export const intakeItems = pgTable(
  'intake_items',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),

    title: text('title').notNull(),
    description: text('description'),

    status: intakeStatusEnum('status').notNull().default('pending'),
    source: intakeSourceEnum('source').notNull().default('manual'),
    /** Where it came from: form id, message id, mail message-id, api token id. */
    sourceRef: jsonb('source_ref').$type<Record<string, unknown>>(),

    /** Set on acceptance. */
    workItemId: uuid('work_item_id').references(() => workItems.id, { onDelete: 'set null' }),
    duplicateOfWorkItemId: uuid('duplicate_of_work_item_id').references(() => workItems.id, {
      onDelete: 'set null',
    }),

    submittedByUserId: uuid('submitted_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    submitterName: text('submitter_name'),
    submitterEmail: text('submitter_email'),

    triagedById: uuid('triaged_by_id').references(() => users.id, { onDelete: 'set null' }),
    triagedAt: timestamp('triaged_at', { withTimezone: true, mode: 'date' }),
    declineReason: text('decline_reason'),
    snoozedUntil: timestamp('snoozed_until', { withTimezone: true, mode: 'date' }),

    ...timestamps(),
    ...softDelete(),
  },
  (table) => [
    index('intake_items_workspace_idx').on(table.workspaceId),
    index('intake_items_workspace_status_idx').on(table.workspaceId, table.status),
    index('intake_items_project_status_idx').on(table.projectId, table.status, table.createdAt),
    index('intake_items_project_idx').on(table.projectId),
    index('intake_items_work_item_idx').on(table.workItemId),
    index('intake_items_duplicate_of_idx').on(table.duplicateOfWorkItemId),
    index('intake_items_submitted_by_idx').on(table.submittedByUserId),
    index('intake_items_triaged_by_idx').on(table.triagedById),
    index('intake_items_snoozed_until_idx').on(table.snoozedUntil),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Automations                                                                */
/* -------------------------------------------------------------------------- */

/**
 * What fires the rule. Persisted as jsonb so a new trigger type ships without a
 * migration; the discriminated union is validated by Zod in `@sprintwire/api`.
 */
export interface AutomationTrigger {
  type:
    | 'work_item.created'
    | 'work_item.updated'
    | 'work_item.state_changed'
    | 'work_item.assigned'
    | 'work_item.commented'
    | 'work_item.due_soon'
    | 'cycle.started'
    | 'cycle.completed'
    | 'intake.received'
    | 'schedule';
  /** Field-level filter for `updated` triggers. */
  fields?: string[];
  /** Cron expression for `schedule` triggers. */
  cron?: string;
  conditions?: AutomationCondition[];
  [key: string]: unknown;
}

export interface AutomationCondition {
  field: string;
  operator: 'eq' | 'neq' | 'in' | 'not_in' | 'contains' | 'gt' | 'lt' | 'is_null' | 'is_not_null';
  value?: unknown;
}

export interface AutomationAction {
  type:
    | 'set_state'
    | 'set_priority'
    | 'assign'
    | 'unassign'
    | 'add_label'
    | 'remove_label'
    | 'set_cycle'
    | 'set_custom_field'
    | 'post_message'
    | 'create_work_item'
    | 'send_notification'
    | 'call_webhook'
    | 'run_agent';
  params: Record<string, unknown>;
}

export const automations = pgTable(
  'automations',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    /** `NULL` = the rule applies workspace-wide. */
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'cascade' }),

    name: text('name').notNull(),
    description: text('description'),
    isEnabled: boolean('is_enabled').notNull().default(true),

    trigger: jsonb('trigger').$type<AutomationTrigger>().notNull(),
    /** Extra conditions ANDed on top of the trigger's own filter. */
    conditions: jsonb('conditions').$type<AutomationCondition[]>().notNull().default([]),
    actions: jsonb('actions').$type<AutomationAction[]>().notNull().default([]),

    /**
     * Actions execute with this member's permissions — the agent/automation
     * never runs as a service account (PROJECT.md §2.5).
     */
    runAsUserId: uuid('run_as_user_id').references(() => users.id, { onDelete: 'set null' }),

    lastRunAt: timestamp('last_run_at', { withTimezone: true, mode: 'date' }),
    lastRunStatus: runStatusEnum('last_run_status'),
    lastRunError: text('last_run_error'),
    runCount: integer('run_count').notNull().default(0),

    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
    ...softDelete(),
  },
  (table) => [
    index('automations_workspace_idx').on(table.workspaceId),
    index('automations_workspace_enabled_idx').on(table.workspaceId, table.isEnabled),
    index('automations_project_idx').on(table.projectId),
    index('automations_run_as_idx').on(table.runAsUserId),
    index('automations_created_by_idx').on(table.createdById),
    index('automations_trigger_idx').using('gin', table.trigger),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Relations                                                                  */
/* -------------------------------------------------------------------------- */

export const intakeItemsRelations = relations(intakeItems, ({ one }) => ({
  workspace: one(workspaces, { fields: [intakeItems.workspaceId], references: [workspaces.id] }),
  project: one(projects, { fields: [intakeItems.projectId], references: [projects.id] }),
  workItem: one(workItems, { fields: [intakeItems.workItemId], references: [workItems.id] }),
  triagedBy: one(users, { fields: [intakeItems.triagedById], references: [users.id] }),
}));

export const automationsRelations = relations(automations, ({ one }) => ({
  workspace: one(workspaces, { fields: [automations.workspaceId], references: [workspaces.id] }),
  project: one(projects, { fields: [automations.projectId], references: [projects.id] }),
  runAs: one(users, { fields: [automations.runAsUserId], references: [users.id] }),
}));

/* -------------------------------------------------------------------------- */
/*  Inferred types                                                             */
/* -------------------------------------------------------------------------- */

export type IntakeItem = typeof intakeItems.$inferSelect;
export type NewIntakeItem = typeof intakeItems.$inferInsert;
export type Automation = typeof automations.$inferSelect;
export type NewAutomation = typeof automations.$inferInsert;
export type IntakeStatus = (typeof intakeStatusEnum.enumValues)[number];
