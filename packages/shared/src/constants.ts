/** Shared constants. Anything a human might want to tune lives here, not inline. */

export const AI_PROVIDERS = ['anthropic', 'openai', 'google', 'openrouter', 'ollama'] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

export const CHANNEL_KINDS = ['public', 'private', 'dm', 'group_dm'] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];

export const LIMITS = {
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
