import { eq, sql } from 'drizzle-orm';

import type { Transaction } from './client.js';
import { workspaceEventSeq } from './schema/system.js';

/**
 * Take the next write number for a workspace.
 *
 * Every committed change in a workspace carries one, and a client that sees a
 * gap knows it missed something and refetches. So anything that publishes a
 * realtime event — a request, or the server's own timer — takes its number
 * here, inside the transaction that made the change.
 *
 * Upsert rather than update: the first write in a workspace has no row yet, and
 * an insert that raced another would fail on the primary key rather than
 * silently allocating twice.
 */
export async function bumpWorkspaceEventSeq(tx: Transaction, workspaceId: string): Promise<number> {
  const [row] = await tx
    .insert(workspaceEventSeq)
    .values({ workspaceId, seq: 1 })
    .onConflictDoUpdate({
      target: workspaceEventSeq.workspaceId,
      set: { seq: sql`${workspaceEventSeq.seq} + 1` },
    })
    .returning({ seq: workspaceEventSeq.seq });

  if (!row) throw new Error('the workspace write counter returned no row');
  return row.seq;
}

/** The workspace's current write number, or 0 before its first write. */
export async function readWorkspaceEventSeq(tx: Transaction, workspaceId: string): Promise<number> {
  const [row] = await tx
    .select({ seq: workspaceEventSeq.seq })
    .from(workspaceEventSeq)
    .where(eq(workspaceEventSeq.workspaceId, workspaceId));
  return row?.seq ?? 0;
}
