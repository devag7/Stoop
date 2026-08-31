/**
 * Public intake forms and their submissions.
 *
 * A form is a public, unauthenticated surface that lands in a project's triage
 * queue. The field list is jsonb rather than a table: forms are edited far more
 * often than they are queried by field, and a Zod schema is derived from this
 * spec at request time to validate the submission.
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
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { primaryId, softDelete, timestamps } from './_shared.js';
import { users, workspaces } from './identity.js';
import { labels, projects, states } from './projects.js';
import { intakeItems } from './intake.js';
import { workItems } from './work-items.js';

/** One field on a public form. Rendered by the web app, validated by Zod. */
export interface FormField {
  key: string;
  label: string;
  type:
    | 'short_text'
    | 'long_text'
    | 'number'
    | 'email'
    | 'url'
    | 'select'
    | 'multi_select'
    | 'checkbox'
    | 'date'
    | 'file';
  required?: boolean;
  placeholder?: string;
  helpText?: string;
  options?: Array<{ value: string; label: string }>;
  /** Maps this answer onto a work item field or custom field on acceptance. */
  mapsTo?: { kind: 'title' | 'description' | 'custom_field'; definitionId?: string };
  position: number;
}

export const forms = pgTable(
  'forms',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),

    name: text('name').notNull(),
    /** Public URL segment: `/f/<slug>`. Unique across the whole instance. */
    slug: text('slug').notNull(),
    description: text('description'),
    fields: jsonb('fields').$type<FormField[]>().notNull().default([]),

    submitLabel: text('submit_label').notNull().default('Submit'),
    successMessage: text('success_message'),
    /** Work items created from this form start here; falls back to the default state. */
    defaultStateId: uuid('default_state_id').references(() => states.id, { onDelete: 'set null' }),
    defaultLabelId: uuid('default_label_id').references(() => labels.id, { onDelete: 'set null' }),
    /** Skip triage and create the work item immediately. */
    autoAccept: boolean('auto_accept').notNull().default(false),

    isPublished: boolean('is_published').notNull().default(false),
    requiresAuth: boolean('requires_auth').notNull().default(false),
    /** Per-IP submissions allowed per hour. `0` disables the limit. */
    rateLimitPerHour: integer('rate_limit_per_hour').notNull().default(20),
    submissionCount: integer('submission_count').notNull().default(0),
    closesAt: timestamp('closes_at', { withTimezone: true, mode: 'date' }),

    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
    ...softDelete(),
  },
  (table) => [
    uniqueIndex('forms_slug_uq').on(table.slug),
    index('forms_workspace_idx').on(table.workspaceId),
    index('forms_workspace_published_idx').on(table.workspaceId, table.isPublished),
    index('forms_project_idx').on(table.projectId),
    index('forms_default_state_idx').on(table.defaultStateId),
    index('forms_default_label_idx').on(table.defaultLabelId),
    index('forms_created_by_idx').on(table.createdById),
  ],
);

export const formSubmissions = pgTable(
  'form_submissions',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    formId: uuid('form_id')
      .notNull()
      .references(() => forms.id, { onDelete: 'cascade' }),

    /** Answers keyed by `FormField.key`. */
    data: jsonb('data').$type<Record<string, unknown>>().notNull(),

    submitterName: text('submitter_name'),
    submitterEmail: text('submitter_email'),
    /** Salted hash — never the raw address (self-host operators inherit GDPR duties). */
    submitterIpHash: text('submitter_ip_hash'),
    userAgent: text('user_agent'),
    /** Set when the submitter was signed in. */
    submittedByUserId: uuid('submitted_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),

    intakeItemId: uuid('intake_item_id').references(() => intakeItems.id, {
      onDelete: 'set null',
    }),
    workItemId: uuid('work_item_id').references(() => workItems.id, { onDelete: 'set null' }),

    isSpam: boolean('is_spam').notNull().default(false),
    ...timestamps(),
    ...softDelete(),
  },
  (table) => [
    index('form_submissions_workspace_idx').on(table.workspaceId),
    index('form_submissions_workspace_created_idx').on(table.workspaceId, table.createdAt),
    index('form_submissions_form_created_idx').on(table.formId, table.createdAt),
    index('form_submissions_intake_item_idx').on(table.intakeItemId),
    index('form_submissions_work_item_idx').on(table.workItemId),
    index('form_submissions_submitted_by_idx').on(table.submittedByUserId),
    index('form_submissions_data_idx').using('gin', table.data),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Relations                                                                  */
/* -------------------------------------------------------------------------- */

export const formsRelations = relations(forms, ({ one, many }) => ({
  workspace: one(workspaces, { fields: [forms.workspaceId], references: [workspaces.id] }),
  project: one(projects, { fields: [forms.projectId], references: [projects.id] }),
  submissions: many(formSubmissions),
}));

export const formSubmissionsRelations = relations(formSubmissions, ({ one }) => ({
  form: one(forms, { fields: [formSubmissions.formId], references: [forms.id] }),
  intakeItem: one(intakeItems, {
    fields: [formSubmissions.intakeItemId],
    references: [intakeItems.id],
  }),
  workItem: one(workItems, { fields: [formSubmissions.workItemId], references: [workItems.id] }),
}));

/* -------------------------------------------------------------------------- */
/*  Inferred types                                                             */
/* -------------------------------------------------------------------------- */

export type Form = typeof forms.$inferSelect;
export type NewForm = typeof forms.$inferInsert;
export type FormSubmission = typeof formSubmissions.$inferSelect;
export type NewFormSubmission = typeof formSubmissions.$inferInsert;
