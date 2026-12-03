/**
 * Why something failed, in words a person can act on.
 *
 * The server's own messages are written for people (`errors.*` in
 * `@stoop/shared`, and anything else is masked before it leaves), so those
 * are shown as they are. A request that never got an answer has no message
 * worth showing ("Failed to fetch"), and the useful thing to say is that the
 * connection is the problem.
 */
export function failureReason(error: unknown): string {
  const answered = hasHttpStatus(error);
  const message = error instanceof Error ? error.message.trim() : '';
  if (!answered || !message) return 'Check your connection and try again.';
  return /[.!?]$/.test(message) ? message : `${message}.`;
}

/** tRPC puts the HTTP status of an answered request on `error.data`. */
function hasHttpStatus(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const data = (error as { data?: { httpStatus?: unknown } | null }).data;
  return typeof data?.httpStatus === 'number';
}
