/**
 * Every enumerated domain value in SprintWire lives here as a real Postgres
 * enum type. One file so the type namespace is easy to audit for collisions —
 * Postgres enum type names are global to the database.
 */

import { pgEnum } from 'drizzle-orm/pg-core';

/* -------------------------------------------------------------------------- */
/*  Identity & tenancy                                                         */
/* -------------------------------------------------------------------------- */

export const workspaceRoleEnum = pgEnum('workspace_role', ['owner', 'admin', 'member', 'guest']);

export const teamRoleEnum = pgEnum('team_role', ['lead', 'member']);

export const projectRoleEnum = pgEnum('project_role', ['admin', 'member', 'viewer']);

export const invitationStatusEnum = pgEnum('invitation_status', [
  'pending',
  'accepted',
  'revoked',
  'expired',
]);

/* -------------------------------------------------------------------------- */
/*  Work management                                                            */
/* -------------------------------------------------------------------------- */

export const projectStatusEnum = pgEnum('project_status', [
  'backlog',
  'planned',
  'in_progress',
  'paused',
  'completed',
  'cancelled',
]);

export const projectVisibilityEnum = pgEnum('project_visibility', ['workspace', 'private']);

/** Workflow column grouping. Drives board columns, burndown, and "is it done?". */
export const stateGroupEnum = pgEnum('state_group', [
  'backlog',
  'unstarted',
  'started',
  'completed',
  'cancelled',
]);

export const cycleStatusEnum = pgEnum('cycle_status', [
  'draft',
  'upcoming',
  'active',
  'completed',
  'cancelled',
]);

export const moduleStatusEnum = pgEnum('module_status', [
  'backlog',
  'planned',
  'in_progress',
  'paused',
  'completed',
  'cancelled',
]);

export const estimateTypeEnum = pgEnum('estimate_type', ['points', 'time', 'categories']);

export const workItemPriorityEnum = pgEnum('work_item_priority', [
  'none',
  'low',
  'medium',
  'high',
  'urgent',
]);

export const workItemRelationTypeEnum = pgEnum('work_item_relation_type', [
  'blocks',
  'blocked_by',
  'relates_to',
  'duplicates',
]);

export const viewLayoutEnum = pgEnum('view_layout', [
  'board',
  'list',
  'table',
  'calendar',
  'timeline',
]);

export const customFieldKindEnum = pgEnum('custom_field_kind', [
  'text',
  'long_text',
  'number',
  'boolean',
  'date',
  'datetime',
  'select',
  'multi_select',
  'user',
  'url',
  'email',
  'currency',
  'files',
  'relation',
]);

export const customFieldEntityEnum = pgEnum('custom_field_entity', [
  'work_item',
  'project',
  'document',
]);

export const intakeStatusEnum = pgEnum('intake_status', [
  'pending',
  'accepted',
  'declined',
  'duplicate',
  'snoozed',
]);

export const intakeSourceEnum = pgEnum('intake_source', [
  'form',
  'email',
  'message',
  'api',
  'manual',
]);

/** Result of the last execution of an automation rule or a scheduled agent. */
export const runStatusEnum = pgEnum('run_status', ['success', 'failure', 'skipped', 'running']);

export const timeEntrySourceEnum = pgEnum('time_entry_source', ['timer', 'manual', 'import']);

/* -------------------------------------------------------------------------- */
/*  Chat & unification                                                         */
/* -------------------------------------------------------------------------- */

export const channelTypeEnum = pgEnum('channel_type', ['public', 'private', 'dm', 'group_dm']);

export const channelMemberRoleEnum = pgEnum('channel_member_role', ['owner', 'member']);

export const notificationLevelEnum = pgEnum('notification_level', ['all', 'mentions', 'none']);

/**
 * What owns a thread. This is the unification seam: a thread hangs off a
 * channel (its main timeline), off a message (a reply thread), off a work item
 * (what other trackers call "comments"), or off a document (inline discussion).
 * The messages inside are the same rows in every case.
 */
export const threadOwnerTypeEnum = pgEnum('thread_owner_type', [
  'channel',
  'message',
  'work_item',
  'document',
]);

export const messageKindEnum = pgEnum('message_kind', ['user', 'system', 'bot', 'agent']);

export const workItemMessageLinkTypeEnum = pgEnum('work_item_message_link_type', [
  'created_from',
  'mentioned_in',
]);

/* -------------------------------------------------------------------------- */
/*  Docs, files, links                                                         */
/* -------------------------------------------------------------------------- */

export const attachmentEntityEnum = pgEnum('attachment_entity', [
  'work_item',
  'message',
  'document',
  'form_submission',
  'goal',
  'project',
]);

export const linkTargetTypeEnum = pgEnum('link_target_type', [
  'document',
  'work_item',
  'message',
  'channel',
  'project',
  'cycle',
  'goal',
]);

export const goalStatusEnum = pgEnum('goal_status', [
  'draft',
  'on_track',
  'at_risk',
  'off_track',
  'completed',
  'cancelled',
]);

export const goalTargetKindEnum = pgEnum('goal_target_kind', [
  'number',
  'percentage',
  'currency',
  'boolean',
  'work_item_count',
]);

/* -------------------------------------------------------------------------- */
/*  AI                                                                         */
/* -------------------------------------------------------------------------- */

export const aiProviderEnum = pgEnum('ai_provider', [
  'anthropic',
  'openai',
  'google',
  'openrouter',
  'ollama',
  'azure_openai',
]);

export const agentDeliveryTargetEnum = pgEnum('agent_delivery_target', [
  'channel',
  'direct_message',
  'work_item_comment',
  'document',
  'email',
  'webhook',
  'none',
]);

/* -------------------------------------------------------------------------- */
/*  Platform                                                                   */
/* -------------------------------------------------------------------------- */

/** Broad polymorphic discriminator for notifications and the activity log. */
export const entityTypeEnum = pgEnum('entity_type', [
  'organization',
  'workspace',
  'member',
  'team',
  'project',
  'work_item',
  'cycle',
  'module',
  'state',
  'label',
  'estimate',
  'view',
  'automation',
  'intake_item',
  'time_entry',
  'attachment',
  'channel',
  'thread',
  'message',
  'document',
  'goal',
  'form',
  'form_submission',
  'agent',
  'webhook',
  'api_token',
]);

export const actorTypeEnum = pgEnum('actor_type', ['user', 'agent', 'system', 'integration']);

export const notificationTypeEnum = pgEnum('notification_type', [
  'mention',
  // A message in a direct conversation. Its own type rather than `mention`,
  // because the inbox filters them separately and "you were mentioned" is not
  // what somebody writing to you directly did.
  'direct_message',
  'assignment',
  'state_change',
  'comment',
  'reaction',
  'review_request',
  'due_soon',
  'relation',
  'automation',
  'agent',
  'invitation',
  'document_shared',
  'intake_received',
  // "Remind me about this" coming due, and a scheduled message that could not send.
  'reminder',
]);

/**
 * Where a scheduled message is in its life.
 *
 * `sending` is a lease, not a resting state: the claim sets it, and a row still
 * in it after the lease has expired was taken by a process that died, so it is
 * claimable again rather than lost.
 */
export const scheduledMessageStatusEnum = pgEnum('scheduled_message_status', [
  'pending',
  'sending',
  'sent',
  'failed',
  'cancelled',
]);
