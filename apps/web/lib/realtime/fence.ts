/**
 * The client half of "never a stale read after your own write".
 *
 * The server stamps every workspace write with a commit-ordered counter and
 * reports it on `x-sprintwire-seq`. This remembers the highest number this tab
 * has seen, and answers two questions with it:
 *
 *  - **Is this live event something I already have?** Yes if its `seq` is at or
 *    below the fence. That is the echo of a change this tab just made: the
 *    optimistic update already drew it, and re-applying makes a card the user
 *    dragged visibly settle twice.
 *  - **Is this response older than something I have already applied?** Yes if
 *    its `seq` is below the fence, which means the snapshot predates a write
 *    this tab knows about and must not be rendered over it.
 *
 * ## Why not compare actor ids instead
 *
 * Suppressing events whose `actorId` is the current user looks equivalent and
 * is not: the same person with a channel open in two tabs would have every
 * change made in one silently dropped by the other. The counter does not care
 * who made a change, only whether this tab has it, which is the actual
 * question.
 *
 * ## The one race, and why it is cheap
 *
 * A live event can arrive fractionally before the HTTP response for the
 * mutation that caused it — both are sent after the same commit. The fence has
 * not moved yet, so the event is treated as news and triggers a refetch this
 * tab did not need. It costs one request, and it happens in the window between
 * two messages sent microseconds apart. The alternative — holding events back
 * to see whether a response follows — would delay every legitimate update from
 * everyone else to save an occasional fetch.
 */

export interface Fence {
  /**
   * Record a counter this tab has observed. Monotonic: an older value is
   * ignored rather than moving the fence backwards.
   */
  record(workspaceId: string, seq: number): void;
  /** The highest counter seen for a workspace. Zero before anything is known. */
  applied(workspaceId: string): number;
  /** True when an event carries nothing this tab does not already have. */
  isEcho(workspaceId: string, seq: number): boolean;
  /** True when a response's snapshot predates a write this tab has applied. */
  isStale(workspaceId: string, seq: number): boolean;
}

export function createFence(): Fence {
  const seen = new Map<string, number>();

  return {
    record(workspaceId, seq) {
      const current = seen.get(workspaceId) ?? 0;
      if (seq > current) seen.set(workspaceId, seq);
    },

    applied(workspaceId) {
      return seen.get(workspaceId) ?? 0;
    },

    isEcho(workspaceId, seq) {
      // At *or below*: an event carrying exactly the fence is the write this
      // tab just made, coming back around.
      return seq <= (seen.get(workspaceId) ?? 0);
    },

    isStale(workspaceId, seq) {
      // Strictly below. A response that observed exactly the fence is current —
      // it saw the same write, and refetching would achieve nothing.
      return seq < (seen.get(workspaceId) ?? 0);
    },
  };
}

/** The header the server reports the workspace write counter on. */
export const SEQ_HEADER = 'x-sprintwire-seq';

/**
 * Read the counter off a response, if it carries one.
 *
 * Absent for anything that never reached a workspace-scoped procedure — sign-in,
 * the health check, an unauthenticated call — which is not an error and not
 * worth distinguishing from zero at the call site.
 */
export function readSeqHeader(response: { headers: { get(name: string): string | null } }):
  | number
  | undefined {
  const raw = response.headers.get(SEQ_HEADER);
  if (raw === null) return undefined;

  const seq = Number(raw);
  // A header is whatever arrived on the wire, including from a proxy that
  // decided to rewrite it. A fence moved to NaN would compare false against
  // everything and silently stop suppressing echoes.
  return Number.isSafeInteger(seq) && seq >= 0 ? seq : undefined;
}
