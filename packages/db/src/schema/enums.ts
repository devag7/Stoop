/**
 * Every enumerated domain value lives here as a real Postgres
 * enum type. One file so the type namespace is easy to audit for collisions —
 * Postgres enum type names are global to the database.
 */

import { pgEnum } from 'drizzle-orm/pg-core';

/* -------------------------------------------------------------------------- */
/*  Identity & tenancy                                                         */
/* -------------------------------------------------------------------------- */

export const workspaceRoleEnum = pgEnum('workspace_role', ['owner', 'admin', 'member', 'guest']);

export const teamRoleEnum = pgEnum('team_role', ['lead', 'member']);

export const invitationStatusEnum = pgEnum('invitation_status', [
  'pending',
  'accepted',
  'revoked',
  'expired',
]);

/* -------------------------------------------------------------------------- */
/*  Automation                                                                 */
/* -------------------------------------------------------------------------- */

/** Result of the last execution of a workflow or a scheduled agent. */
export const runStatusEnum = pgEnum('run_status', ['success', 'failure', 'skipped', 'running']);

/* -------------------------------------------------------------------------- */
/*  Chat                                                                       */
/* -------------------------------------------------------------------------- */

export const channelTypeEnum = pgEnum('channel_type', ['public', 'private', 'dm', 'group_dm']);

export const channelMemberRoleEnum = pgEnum('channel_member_role', ['owner', 'member']);

export const notificationLevelEnum = pgEnum('notification_level', ['all', 'mentions', 'none']);

/**
 * What owns a thread: a channel (its main timeline), a message (a reply
 * thread), or a document (inline discussion). The messages inside are the same
 * rows in every case.
 */
export const threadOwnerTypeEnum = pgEnum('thread_owner_type', ['channel', 'message', 'document']);

export const messageKindEnum = pgEnum('message_kind', ['user', 'system', 'bot', 'agent']);

/* -------------------------------------------------------------------------- */
/*  Docs, files, links                                                         */
/* -------------------------------------------------------------------------- */

export const attachmentEntityEnum = pgEnum('attachment_entity', ['message', 'document']);

export const linkTargetTypeEnum = pgEnum('link_target_type', ['document', 'message', 'channel']);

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
  'automation',
  'attachment',
  'channel',
  'thread',
  'message',
  'document',
  'agent',
  'api_token',
]);

export const actorTypeEnum = pgEnum('actor_type', ['user', 'agent', 'system', 'integration']);

export const notificationTypeEnum = pgEnum('notification_type', [
  'mention',
  // A message in a direct conversation. Its own type rather than `mention`,
  // because the inbox filters them separately and "you were mentioned" is not
  // what somebody writing to you directly did.
  'direct_message',
  // A reply in a thread you started or took part in.
  'comment',
  'reaction',
  'automation',
  'agent',
  'invitation',
  'document_shared',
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
