/** Shared constants. Anything a human might want to tune lives here, not inline. */

export const APP_NAME = 'SprintWire';

/** Vector dimension for embeddings. Changing this requires a schema migration. */
export const EMBEDDING_DIMENSION = 1536;

export const AI_PROVIDERS = ['anthropic', 'openai', 'google', 'openrouter', 'ollama'] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

export const WORK_ITEM_LAYOUTS = ['board', 'list', 'table', 'calendar', 'timeline'] as const;
export type WorkItemLayout = (typeof WORK_ITEM_LAYOUTS)[number];

/** Workflow state groups. Order is meaningful — it drives board column order. */
export const STATE_GROUPS = [
  'backlog',
  'unstarted',
  'started',
  'completed',
  'cancelled',
] as const;
export type StateGroup = (typeof STATE_GROUPS)[number];

export const RELATION_TYPES = ['blocks', 'blocked_by', 'relates_to', 'duplicates'] as const;
export type RelationType = (typeof RELATION_TYPES)[number];

export const CHANNEL_KINDS = ['public', 'private', 'dm', 'group_dm'] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];

/**
 * How a work item and a message came to be linked.
 * `created_from` — the item was created out of the message.
 * `mentioned_in` — the item was @-mentioned in the message.
 * Both render a live status chip; only the first carries thread context.
 */
export const LINK_TYPES = ['created_from', 'mentioned_in'] as const;
export type LinkType = (typeof LINK_TYPES)[number];

export const LIMITS = {
  workItemTitle: 512,
  messageBody: 16_000,
  documentTitle: 512,
  attachmentBytes: 100 * 1024 * 1024,
  bulkOperationItems: 500,
  /** Above this, the agent must preview even for non-destructive changes. */
  agentBulkPreviewThreshold: 10,
  searchResults: 50,
  ragChunks: 12,
} as const;

export const RATE_LIMITS = {
  apiPerMinute: 600,
  aiRequestsPerMinute: 20,
  importJobsPerHour: 5,
  authAttemptsPerMinute: 10,
} as const;

export const PAGINATION = {
  defaultLimit: 50,
  maxLimit: 200,
} as const;
