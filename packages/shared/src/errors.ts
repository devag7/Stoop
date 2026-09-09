/**
 * Error taxonomy.
 *
 * Every error carries a stable `code` and a message written for the person who
 * hits it — what went wrong and what to do about it. These messages surface in
 * the UI, in API responses, and back to the AI agent as retry feedback, so
 * vagueness costs three times over.
 */

export const ERROR_CODES = [
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'VALIDATION_FAILED',
  'RATE_LIMITED',
  'PAYLOAD_TOO_LARGE',
  'AI_PROVIDER_ERROR',
  'AI_KEY_MISSING',
  'AI_BUDGET_EXHAUSTED',
  'AI_CONFIRMATION_REQUIRED',
  'IMPORT_FAILED',
  'INTERNAL',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

const HTTP_STATUS: Record<ErrorCode, number> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  VALIDATION_FAILED: 422,
  RATE_LIMITED: 429,
  PAYLOAD_TOO_LARGE: 413,
  AI_PROVIDER_ERROR: 502,
  AI_KEY_MISSING: 400,
  AI_BUDGET_EXHAUSTED: 402,
  AI_CONFIRMATION_REQUIRED: 428,
  IMPORT_FAILED: 422,
  INTERNAL: 500,
};

export interface AppErrorOptions {
  /** Structured detail — safe to show the user and to hand back to the agent. */
  details?: Record<string, unknown>;
  /** Underlying cause. Logged, never serialized to the client. */
  cause?: unknown;
  /** Seconds until a retry could succeed. Only meaningful for RATE_LIMITED. */
  retryAfter?: number;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: Record<string, unknown>;
  readonly retryAfter?: number;

  constructor(code: ErrorCode, message: string, options: AppErrorOptions = {}) {
    super(message, { cause: options.cause });
    this.name = 'AppError';
    this.code = code;
    this.status = HTTP_STATUS[code];
    this.details = options.details;
    this.retryAfter = options.retryAfter;
  }

  /** Client-safe shape. Never includes `cause`. */
  toJSON() {
    return {
      code: this.code,
      message: this.message,
      ...(this.details ? { details: this.details } : {}),
      ...(this.retryAfter !== undefined ? { retryAfter: this.retryAfter } : {}),
    };
  }
}

export const errors = {
  unauthenticated: () => new AppError('UNAUTHENTICATED', 'Sign in to continue.'),

  forbidden: (action: string) =>
    new AppError('FORBIDDEN', `You do not have permission to ${action}.`, {
      details: { action },
    }),

  notFound: (resource: string) =>
    new AppError('NOT_FOUND', `That ${resource} does not exist, or you cannot access it.`, {
      details: { resource },
    }),

  conflict: (message: string, details?: Record<string, unknown>) =>
    new AppError('CONFLICT', message, { details }),

  /**
   * An argument the schema admits but the domain does not.
   *
   * Zod covers shape; this covers the rest — a vector of the wrong width, a
   * workspace id that is not a uuid. `VALIDATION_FAILED` had been in
   * `ERROR_CODES` since Phase 1 with no helper, so the three sites that needed
   * it each built an `AppError` by hand.
   */
  invalid: (message: string, details?: Record<string, unknown>) =>
    new AppError('VALIDATION_FAILED', message, { details }),

  rateLimited: (retryAfter: number) =>
    new AppError('RATE_LIMITED', `Too many requests. Try again in ${retryAfter} seconds.`, {
      retryAfter,
    }),

  aiKeyMissing: () =>
    new AppError(
      'AI_KEY_MISSING',
      'No AI provider key is set for this workspace. Add one in Settings → AI to use the assistant.',
    ),

  /**
   * The workspace has spent its monthly cap on this provider.
   *
   * A refusal, not a warning: the cap exists so that a runaway agent loop costs
   * a bounded amount, and a cap that only warns is a cap that has already been
   * exceeded by the time anybody reads it. It clears on the first of the month
   * without anyone doing anything, so the message says when rather than only
   * what.
   *
   * `spent` and `budget` go in the details because the useful next action —
   * raise the cap, or wait — depends on how far over it is.
   */
  aiBudgetExhausted: (provider: string, spent: number, budget: number) =>
    new AppError(
      'AI_BUDGET_EXHAUSTED',
      `This workspace has spent its ${provider} budget for the month ($${spent.toFixed(2)} of $${budget.toFixed(2)}). Raise the cap in Settings → AI, or wait for the next calendar month.`,
      { details: { provider, spentUsd: spent, budgetUsd: budget } },
    ),

  aiProvider: (provider: string, cause?: unknown) =>
    new AppError('AI_PROVIDER_ERROR', `${provider} did not respond as expected. Try again.`, {
      details: { provider },
      cause,
    }),

  /**
   * The provider cannot do this at all — as against having failed to.
   *
   * Separate from `aiProvider` because that one ends in "Try again", and here
   * there is nothing to try: Anthropic has no embeddings endpoint, and no
   * number of retries will give it one. Telling somebody to retry a request
   * that cannot succeed is how an afternoon disappears.
   *
   * `remedy` says what would work instead, and is the whole value of the error.
   */
  aiUnsupported: (provider: string, capability: string, remedy: string) =>
    new AppError('AI_PROVIDER_ERROR', `${provider} does not provide ${capability}. ${remedy}`, {
      details: { provider, capability },
    }),

  /**
   * Raised when an agent attempts a mutation no approval authorises — because
   * none was presented, or because the one presented was for a different call,
   * is still pending, has expired, or has already been spent.
   *
   * `details.reason` says which, and the message says what to do about it. Both
   * go back to the agent as retry feedback (§7 rule 1), where the difference
   * between "wait for the user" and "propose it again" decides what it does
   * next. See docs/PROJECT.md §7, rule 3.
   */
  confirmationRequired: (summary: string, details?: Record<string, unknown>) =>
    new AppError('AI_CONFIRMATION_REQUIRED', summary, { details }),

  internal: (cause?: unknown) =>
    new AppError('INTERNAL', 'Something went wrong on our side. This has been logged.', { cause }),
} as const;
