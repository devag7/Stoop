import type { WorkspaceContext } from '../context.js';

/**
 * Ask the job clock to come back by `at`, once this request's transaction has
 * committed (the clock would find nothing before then). A no-op on self-host,
 * where the clock is in-process and polls.
 */
export function wakeAt(
  ctx: Pick<WorkspaceContext, 'wake' | 'afterCommit'>,
  at: Date | undefined,
): void {
  const wake = ctx.wake;
  if (!at || !wake) return;
  ctx.afterCommit(() => wake(at));
}
