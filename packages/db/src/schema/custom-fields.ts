/**
 * Custom properties.
 *
 * A definition declares the field (kind, options, scope); a value stores one
 * answer as jsonb. The jsonb is typed *by* the definition's `kind` — the API
 * layer derives a Zod schema per definition and validates on write, so the
 * database stores exactly one shape per field and reads never have to guess.
 */

import { relations } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  index,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { polymorphicId, primaryId, softDelete, timestamps } from './_shared.js';
import { customFieldEntityEnum, customFieldKindEnum } from './enums.js';
import { users, workspaces } from './identity.js';
import { projects } from './projects.js';

/** One selectable option for `select` / `multi_select` fields. */
export interface CustomFieldOption {
  id: string;
  label: string;
  color?: string;
  position: number;
}

/** Kind-specific settings: min/max, precision, currency code, relation target. */
export interface CustomFieldSettings {
  min?: number;
  max?: number;
  precision?: number;
  currency?: string;
  relationEntity?: string;
  allowMultiple?: boolean;
  placeholder?: string;
  [key: string]: unknown;
}

export const customFieldDefinitions = pgTable(
  'custom_field_definitions',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    /** `NULL` = available to every project in the workspace. */
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'cascade' }),
    /** Which entity type the field hangs off. */
    entityType: customFieldEntityEnum('entity_type').notNull().default('work_item'),

    /** Stable machine key — what importers, the API, and AI tools address it by. */
    key: text('key').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    kind: customFieldKindEnum('kind').notNull(),
    options: jsonb('options').$type<CustomFieldOption[]>().notNull().default([]),
    settings: jsonb('settings').$type<CustomFieldSettings>().notNull().default({}),
    defaultValue: jsonb('default_value'),

    isRequired: boolean('is_required').notNull().default(false),
    showOnCard: boolean('show_on_card').notNull().default(false),
    position: doublePrecision('position').notNull().default(0),

    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
    ...softDelete(),
  },
  (table) => [
    uniqueIndex('custom_field_definitions_scope_key_uq').on(
      table.workspaceId,
      table.projectId,
      table.entityType,
      table.key,
    ),
    index('custom_field_definitions_workspace_idx').on(table.workspaceId),
    index('custom_field_definitions_workspace_entity_idx').on(table.workspaceId, table.entityType),
    index('custom_field_definitions_project_idx').on(table.projectId),
    index('custom_field_definitions_created_by_idx').on(table.createdById),
  ],
);

/**
 * `entity_id` is polymorphic (work item / project / document) and therefore
 * carries no foreign key — the referenced table is chosen by the definition's
 * `entity_type`. Deletion of the owning row is handled by the procedure layer,
 * with a nightly reconciliation job as the backstop.
 */
export const customFieldValues = pgTable(
  'custom_field_values',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    definitionId: uuid('definition_id')
      .notNull()
      .references(() => customFieldDefinitions.id, { onDelete: 'cascade' }),
    entityType: customFieldEntityEnum('entity_type').notNull().default('work_item'),
    entityId: polymorphicId('entity_id').notNull(),
    /** Shape is dictated by the definition's `kind`. Always a JSON scalar/array. */
    value: jsonb('value'),
    updatedById: uuid('updated_by_id').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('custom_field_values_definition_entity_uq').on(table.definitionId, table.entityId),
    index('custom_field_values_workspace_idx').on(table.workspaceId),
    index('custom_field_values_definition_idx').on(table.definitionId),
    index('custom_field_values_entity_idx').on(table.entityType, table.entityId),
    index('custom_field_values_workspace_entity_idx').on(table.workspaceId, table.entityId),
    index('custom_field_values_updated_by_idx').on(table.updatedById),
    // Containment lookups for "find every item where field X = Y".
    index('custom_field_values_value_idx').using('gin', table.value),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Relations                                                                  */
/* -------------------------------------------------------------------------- */

export const customFieldDefinitionsRelations = relations(
  customFieldDefinitions,
  ({ one, many }) => ({
    workspace: one(workspaces, {
      fields: [customFieldDefinitions.workspaceId],
      references: [workspaces.id],
    }),
    project: one(projects, {
      fields: [customFieldDefinitions.projectId],
      references: [projects.id],
    }),
    values: many(customFieldValues),
  }),
);

export const customFieldValuesRelations = relations(customFieldValues, ({ one }) => ({
  definition: one(customFieldDefinitions, {
    fields: [customFieldValues.definitionId],
    references: [customFieldDefinitions.id],
  }),
}));

/* -------------------------------------------------------------------------- */
/*  Inferred types                                                             */
/* -------------------------------------------------------------------------- */

export type CustomFieldDefinition = typeof customFieldDefinitions.$inferSelect;
export type NewCustomFieldDefinition = typeof customFieldDefinitions.$inferInsert;
export type CustomFieldValue = typeof customFieldValues.$inferSelect;
export type NewCustomFieldValue = typeof customFieldValues.$inferInsert;
export type CustomFieldKind = (typeof customFieldKindEnum.enumValues)[number];
