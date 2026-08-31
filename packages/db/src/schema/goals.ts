/**
 * Goals (OKRs) and their measurable targets.
 *
 * A goal is the objective; a `goal_target` is one key result. Progress on a
 * target is either entered by hand or derived from a linked project/cycle/view,
 * recomputed by a job — never stored in two places.
 */

import { relations, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  check,
  date,
  doublePrecision,
  index,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

import { primaryId, softDelete, timestamps } from './_shared.js';
import { goalStatusEnum, goalTargetKindEnum } from './enums.js';
import { teams, users, workspaces } from './identity.js';
import { cycles, projects, views } from './projects.js';

export const goals = pgTable(
  'goals',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    /** Goals ladder: company -> team -> squad. */
    parentGoalId: uuid('parent_goal_id').references((): AnyPgColumn => goals.id, {
      onDelete: 'set null',
    }),

    name: text('name').notNull(),
    description: text('description'),

    ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'set null' }),
    teamId: uuid('team_id').references(() => teams.id, { onDelete: 'set null' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),

    status: goalStatusEnum('status').notNull().default('draft'),
    /** 0..1, recomputed from targets. Denormalised so lists never fan out. */
    progress: doublePrecision('progress').notNull().default(0),

    /** The OKR period, e.g. a quarter. */
    startDate: date('start_date'),
    endDate: date('end_date'),

    closedAt: timestamp('closed_at', { withTimezone: true, mode: 'date' }),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
    ...softDelete(),
  },
  (table) => [
    index('goals_workspace_idx').on(table.workspaceId),
    index('goals_workspace_status_idx').on(table.workspaceId, table.status),
    index('goals_workspace_period_idx').on(table.workspaceId, table.startDate, table.endDate),
    index('goals_parent_idx').on(table.parentGoalId),
    index('goals_owner_idx').on(table.ownerId),
    index('goals_team_idx').on(table.teamId),
    index('goals_project_idx').on(table.projectId),
    index('goals_created_by_idx').on(table.createdById),
    check('goals_progress_range_ck', sql`${table.progress} >= 0 AND ${table.progress} <= 1`),
    check(
      'goals_parent_not_self_ck',
      sql`${table.parentGoalId} IS NULL OR ${table.parentGoalId} <> ${table.id}`,
    ),
  ],
);

export const goalTargets = pgTable(
  'goal_targets',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    goalId: uuid('goal_id')
      .notNull()
      .references(() => goals.id, { onDelete: 'cascade' }),

    name: text('name').notNull(),
    kind: goalTargetKindEnum('kind').notNull().default('number'),
    unit: text('unit'),

    startValue: doublePrecision('start_value').notNull().default(0),
    targetValue: doublePrecision('target_value').notNull(),
    currentValue: doublePrecision('current_value').notNull().default(0),

    /**
     * When set, `current_value` is derived — a job counts completed work items
     * in this project / cycle / saved view instead of a human updating it.
     */
    sourceProjectId: uuid('source_project_id').references(() => projects.id, {
      onDelete: 'set null',
    }),
    sourceCycleId: uuid('source_cycle_id').references(() => cycles.id, { onDelete: 'set null' }),
    sourceViewId: uuid('source_view_id').references(() => views.id, { onDelete: 'set null' }),

    position: doublePrecision('position').notNull().default(0),
    lastComputedAt: timestamp('last_computed_at', { withTimezone: true, mode: 'date' }),
    ...timestamps(),
    ...softDelete(),
  },
  (table) => [
    index('goal_targets_workspace_idx').on(table.workspaceId),
    index('goal_targets_goal_idx').on(table.goalId),
    index('goal_targets_source_project_idx').on(table.sourceProjectId),
    index('goal_targets_source_cycle_idx').on(table.sourceCycleId),
    index('goal_targets_source_view_idx').on(table.sourceViewId),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Relations                                                                  */
/* -------------------------------------------------------------------------- */

export const goalsRelations = relations(goals, ({ one, many }) => ({
  workspace: one(workspaces, { fields: [goals.workspaceId], references: [workspaces.id] }),
  parent: one(goals, {
    relationName: 'goalTree',
    fields: [goals.parentGoalId],
    references: [goals.id],
  }),
  children: many(goals, { relationName: 'goalTree' }),
  owner: one(users, { fields: [goals.ownerId], references: [users.id] }),
  team: one(teams, { fields: [goals.teamId], references: [teams.id] }),
  targets: many(goalTargets),
}));

export const goalTargetsRelations = relations(goalTargets, ({ one }) => ({
  goal: one(goals, { fields: [goalTargets.goalId], references: [goals.id] }),
}));

/* -------------------------------------------------------------------------- */
/*  Inferred types                                                             */
/* -------------------------------------------------------------------------- */

export type Goal = typeof goals.$inferSelect;
export type NewGoal = typeof goals.$inferInsert;
export type GoalTarget = typeof goalTargets.$inferSelect;
export type NewGoalTarget = typeof goalTargets.$inferInsert;
export type GoalStatus = (typeof goalStatusEnum.enumValues)[number];
