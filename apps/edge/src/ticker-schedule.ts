/** When the ticker should wake next. Pure, so it is tested without a Worker runtime. */

export const MAX_SLEEP_MS = 60_000;
export const MIN_SLEEP_MS = 1_000;

/** When to wake next, from the app's answer. */
export function nextWake(answer: { nextDueAt: string | null; more: boolean }, now: number): number {
  if (answer.more) return now + MIN_SLEEP_MS;
  const due = answer.nextDueAt ? Date.parse(answer.nextDueAt) : Number.NaN;
  const sleep = Number.isFinite(due) ? due - now : MAX_SLEEP_MS;
  return now + Math.min(MAX_SLEEP_MS, Math.max(MIN_SLEEP_MS, sleep));
}
