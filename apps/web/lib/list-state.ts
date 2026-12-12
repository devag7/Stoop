/**
 * What a screen built on queries should show: a skeleton, an error, or itself.
 *
 * Two mistakes this exists to stop repeating:
 *
 * - **A skeleton that never ends.** A list query waits (disabled) until the
 *   workspace is known. When the workspace lookup fails, the list stays
 *   "pending" for ever and so did the skeleton.
 * - **An error that reads as "nothing here".** A failed list showed its empty
 *   state ("You are all caught up", "Nothing saved"), which is a lie that
 *   looks like good news.
 *
 * So: any failure wins, then any wait, then the data.
 */
export interface QueryLike {
  isPending: boolean;
  isError: boolean;
  error?: unknown;
  refetch: () => unknown;
}

export type ListStatus = 'loading' | 'error' | 'ready';

export function listState(...queries: QueryLike[]): {
  status: ListStatus;
  /** The first failure, for `failureReason`. */
  error: unknown;
  retry: () => void;
} {
  const failed = queries.filter((query) => query.isError);
  const status: ListStatus =
    failed.length > 0 ? 'error' : queries.some((query) => query.isPending) ? 'loading' : 'ready';
  return {
    status,
    error: failed[0]?.error,
    retry: () => {
      for (const query of failed) void query.refetch();
    },
  };
}
