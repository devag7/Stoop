/**
 * Zod schemas derived from the Drizzle tables.
 *
 * This file is the seam described in PROJECT.md §5: the database is the single
 * source of truth, and `@sprintwire/api` builds its tRPC inputs by `.pick()` /
 * `.omit()` / `.extend()` on these — never by hand-writing a parallel shape.
 * A column that changes type here fails the API build, which is the point.
 *
 * Naming: `insert<Entity>Schema` / `select<Entity>Schema`, one pair per table.
 *
 * NOTE: `search_tsv` is a GENERATED column and is therefore absent from every
 * insert schema. `embedding` and `ai_context` are present but nullable — they
 * are written by the async embedding pipeline, not by user-facing procedures,
 * which typically `.omit()` them.
 */

import { createInsertSchema, createSelectSchema } from 'drizzle-zod';

import { agents, aiAuditLog, aiKeys } from './ai.js';
import {
  channelMembers,
  channels,
  messages,
  reactions,
  threads,
  workItemMessageLinks,
} from './chat.js';
import { customFieldDefinitions, customFieldValues } from './custom-fields.js';
import { documentLinks, documents } from './documents.js';
import { formSubmissions, forms } from './forms.js';
import { goalTargets, goals } from './goals.js';
import {
  accounts,
  invitations,
  members,
  organizations,
  sessions,
  teamMembers,
  teams,
  users,
  verifications,
  workspaces,
} from './identity.js';
import { automations, intakeItems } from './intake.js';
import {
  cycles,
  estimatePoints,
  estimates,
  labels,
  modules,
  projectMembers,
  projects,
  states,
  views,
} from './projects.js';
import { activityLog, apiTokens, notifications, webhooks } from './system.js';
import { attachments, timeEntries } from './tracking.js';
import {
  workItemAssignees,
  workItemLabels,
  workItemModules,
  workItemRelations,
  workItems,
} from './work-items.js';

/* -------------------------------------------------------------------------- */
/*  Identity & tenancy                                                         */
/* -------------------------------------------------------------------------- */

export const insertUserSchema = createInsertSchema(users);
export const selectUserSchema = createSelectSchema(users);

export const insertSessionSchema = createInsertSchema(sessions);
export const selectSessionSchema = createSelectSchema(sessions);

export const insertAccountSchema = createInsertSchema(accounts);
export const selectAccountSchema = createSelectSchema(accounts);

export const insertVerificationSchema = createInsertSchema(verifications);
export const selectVerificationSchema = createSelectSchema(verifications);

export const insertOrganizationSchema = createInsertSchema(organizations);
export const selectOrganizationSchema = createSelectSchema(organizations);

export const insertWorkspaceSchema = createInsertSchema(workspaces);
export const selectWorkspaceSchema = createSelectSchema(workspaces);

export const insertMemberSchema = createInsertSchema(members);
export const selectMemberSchema = createSelectSchema(members);

export const insertTeamSchema = createInsertSchema(teams);
export const selectTeamSchema = createSelectSchema(teams);

export const insertTeamMemberSchema = createInsertSchema(teamMembers);
export const selectTeamMemberSchema = createSelectSchema(teamMembers);

export const insertInvitationSchema = createInsertSchema(invitations);
export const selectInvitationSchema = createSelectSchema(invitations);

/* -------------------------------------------------------------------------- */
/*  Projects & planning containers                                             */
/* -------------------------------------------------------------------------- */

export const insertProjectSchema = createInsertSchema(projects);
export const selectProjectSchema = createSelectSchema(projects);

export const insertProjectMemberSchema = createInsertSchema(projectMembers);
export const selectProjectMemberSchema = createSelectSchema(projectMembers);

export const insertStateSchema = createInsertSchema(states);
export const selectStateSchema = createSelectSchema(states);

export const insertCycleSchema = createInsertSchema(cycles);
export const selectCycleSchema = createSelectSchema(cycles);

export const insertModuleSchema = createInsertSchema(modules);
export const selectModuleSchema = createSelectSchema(modules);

export const insertLabelSchema = createInsertSchema(labels);
export const selectLabelSchema = createSelectSchema(labels);

export const insertEstimateSchema = createInsertSchema(estimates);
export const selectEstimateSchema = createSelectSchema(estimates);

export const insertEstimatePointSchema = createInsertSchema(estimatePoints);
export const selectEstimatePointSchema = createSelectSchema(estimatePoints);

export const insertViewSchema = createInsertSchema(views);
export const selectViewSchema = createSelectSchema(views);

/* -------------------------------------------------------------------------- */
/*  Work items                                                                 */
/* -------------------------------------------------------------------------- */

export const insertWorkItemSchema = createInsertSchema(workItems);
export const selectWorkItemSchema = createSelectSchema(workItems);

export const insertWorkItemAssigneeSchema = createInsertSchema(workItemAssignees);
export const selectWorkItemAssigneeSchema = createSelectSchema(workItemAssignees);

export const insertWorkItemLabelSchema = createInsertSchema(workItemLabels);
export const selectWorkItemLabelSchema = createSelectSchema(workItemLabels);

export const insertWorkItemModuleSchema = createInsertSchema(workItemModules);
export const selectWorkItemModuleSchema = createSelectSchema(workItemModules);

export const insertWorkItemRelationSchema = createInsertSchema(workItemRelations);
export const selectWorkItemRelationSchema = createSelectSchema(workItemRelations);

/* -------------------------------------------------------------------------- */
/*  Custom fields                                                              */
/* -------------------------------------------------------------------------- */

export const insertCustomFieldDefinitionSchema = createInsertSchema(customFieldDefinitions);
export const selectCustomFieldDefinitionSchema = createSelectSchema(customFieldDefinitions);

export const insertCustomFieldValueSchema = createInsertSchema(customFieldValues);
export const selectCustomFieldValueSchema = createSelectSchema(customFieldValues);

/* -------------------------------------------------------------------------- */
/*  Intake & automation                                                        */
/* -------------------------------------------------------------------------- */

export const insertIntakeItemSchema = createInsertSchema(intakeItems);
export const selectIntakeItemSchema = createSelectSchema(intakeItems);

export const insertAutomationSchema = createInsertSchema(automations);
export const selectAutomationSchema = createSelectSchema(automations);

/* -------------------------------------------------------------------------- */
/*  Time & files                                                               */
/* -------------------------------------------------------------------------- */

export const insertTimeEntrySchema = createInsertSchema(timeEntries);
export const selectTimeEntrySchema = createSelectSchema(timeEntries);

export const insertAttachmentSchema = createInsertSchema(attachments);
export const selectAttachmentSchema = createSelectSchema(attachments);

/* -------------------------------------------------------------------------- */
/*  Chat & unification                                                         */
/* -------------------------------------------------------------------------- */

export const insertChannelSchema = createInsertSchema(channels);
export const selectChannelSchema = createSelectSchema(channels);

export const insertChannelMemberSchema = createInsertSchema(channelMembers);
export const selectChannelMemberSchema = createSelectSchema(channelMembers);

export const insertThreadSchema = createInsertSchema(threads);
export const selectThreadSchema = createSelectSchema(threads);

export const insertMessageSchema = createInsertSchema(messages);
export const selectMessageSchema = createSelectSchema(messages);

export const insertReactionSchema = createInsertSchema(reactions);
export const selectReactionSchema = createSelectSchema(reactions);

export const insertWorkItemMessageLinkSchema = createInsertSchema(workItemMessageLinks);
export const selectWorkItemMessageLinkSchema = createSelectSchema(workItemMessageLinks);

/* -------------------------------------------------------------------------- */
/*  Documents                                                                  */
/* -------------------------------------------------------------------------- */

export const insertDocumentSchema = createInsertSchema(documents);
export const selectDocumentSchema = createSelectSchema(documents);

export const insertDocumentLinkSchema = createInsertSchema(documentLinks);
export const selectDocumentLinkSchema = createSelectSchema(documentLinks);

/* -------------------------------------------------------------------------- */
/*  Goals                                                                      */
/* -------------------------------------------------------------------------- */

export const insertGoalSchema = createInsertSchema(goals);
export const selectGoalSchema = createSelectSchema(goals);

export const insertGoalTargetSchema = createInsertSchema(goalTargets);
export const selectGoalTargetSchema = createSelectSchema(goalTargets);

/* -------------------------------------------------------------------------- */
/*  Forms                                                                      */
/* -------------------------------------------------------------------------- */

export const insertFormSchema = createInsertSchema(forms);
export const selectFormSchema = createSelectSchema(forms);

export const insertFormSubmissionSchema = createInsertSchema(formSubmissions);
export const selectFormSubmissionSchema = createSelectSchema(formSubmissions);

/* -------------------------------------------------------------------------- */
/*  AI                                                                         */
/* -------------------------------------------------------------------------- */

export const insertAgentSchema = createInsertSchema(agents);
export const selectAgentSchema = createSelectSchema(agents);

/**
 * `ai_keys` carries secret material. The insert schema is complete because the
 * writer needs every column, but no procedure may return `selectAiKeySchema`
 * unmodified — use `publicAiKeySchema`.
 */
export const insertAiKeySchema = createInsertSchema(aiKeys);
export const selectAiKeySchema = createSelectSchema(aiKeys);
export const publicAiKeySchema = selectAiKeySchema.omit({
  ciphertext: true,
  iv: true,
  authTag: true,
});

export const insertAiAuditEntrySchema = createInsertSchema(aiAuditLog);
export const selectAiAuditEntrySchema = createSelectSchema(aiAuditLog);

/* -------------------------------------------------------------------------- */
/*  Platform                                                                   */
/* -------------------------------------------------------------------------- */

export const insertNotificationSchema = createInsertSchema(notifications);
export const selectNotificationSchema = createSelectSchema(notifications);

export const insertActivityLogEntrySchema = createInsertSchema(activityLog);
export const selectActivityLogEntrySchema = createSelectSchema(activityLog);

export const insertWebhookSchema = createInsertSchema(webhooks);
export const selectWebhookSchema = createSelectSchema(webhooks);

/** `secret` and `token_hash` are never returned to a client. */
export const insertApiTokenSchema = createInsertSchema(apiTokens);
export const selectApiTokenSchema = createSelectSchema(apiTokens);
export const publicApiTokenSchema = selectApiTokenSchema.omit({ tokenHash: true });

export const publicWebhookSchema = selectWebhookSchema.omit({ secret: true });
