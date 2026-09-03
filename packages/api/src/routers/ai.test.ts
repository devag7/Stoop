import { describe, expect, it } from 'vitest';

import { fingerprintArgs } from '../lib/approvals.js';
import { USER_ID, WORKSPACE_ID, createFakeDb, fakeContext, uuid } from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { aiRouter } from './ai.js';

/**
 * Confirm-before-write, as procedures.
 *
 * The whole mechanism rests on one line: `approve` is refused to an agent. If
 * that check goes, an agent proposes a change and approves its own proposal,
 * and every test above it still passes — the approval exists, it is bound to
 * the right call, it is spent exactly once. It is simply not a person's
 * decision any more. So that is the first thing tested here, and the reason
 * these procedures carry no `ai` block at all.
 */

const APPROVAL_ID = uuid(60);
const OTHER_USER = uuid(61);

function makeCaller(options: Parameters<typeof createFakeDb>[0] = {}, agent = false) {
  const fake = createFakeDb(options);
  const ctx = fakeContext(fake.db, agent ? { actor: { kind: 'agent', origin: 'assistant' } } : {});
  return { ...fake, caller: createCallerFactory(aiRouter)(ctx) };
}

describe('approving', () => {
  it('refuses an agent, whatever it is acting for', async () => {
    const { caller } = makeCaller({ role: 'owner' }, true);
    await expect(caller.approve({ approvalId: APPROVAL_ID })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('refuses an agent asked to decline, for the same reason', async () => {
    // Rejecting is the other half of the decision. An agent that could reject
    // could clear a proposal a person was about to look at.
    const { caller } = makeCaller({ role: 'owner' }, true);
    await expect(caller.reject({ approvalId: APPROVAL_ID })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('names the caller in the predicate, not just the workspace', async () => {
    // A colleague is inside the same row-level security scope. Only the person
    // the agent acts for may approve — anyone else approving would launder a
    // permission the first one does not have.
    const { caller, ops } = makeCaller({
      replies: [[{ id: APPROVAL_ID, path: 'workItem.remove' }]],
    });
    await caller.approve({ approvalId: APPROVAL_ID });

    expect(ops[0]?.params).toContain(USER_ID);
    expect(ops[0]?.params).toContain(WORKSPACE_ID);
    expect(ops[0]?.set?.approvedById).toBe(USER_ID);
  });

  it('will not approve something already spent, or already approved', async () => {
    const { caller, ops } = makeCaller({ replies: [[{ id: APPROVAL_ID, path: 'x' }]] });
    await caller.approve({ approvalId: APPROVAL_ID });

    expect(ops[0]?.where).toContain('"ai_approvals"."consumed_at" is null');
    expect(ops[0]?.where).toContain('"ai_approvals"."approved_at" is null');
  });

  it('reports an approval that is not there as not found', async () => {
    // Same answer for absent, expired, spent and somebody else's: the id is a
    // bearer capability and the difference is a probe result.
    const { caller } = makeCaller({ replies: [[]] });
    await expect(caller.approve({ approvalId: APPROVAL_ID })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('proposing', () => {
  it('records the fingerprint of the arguments, not the arguments alone', async () => {
    // Storing only `args` would leave the binding to be recomputed at execution
    // from a column somebody could later decide to normalise.
    const args = { workspaceId: WORKSPACE_ID, id: uuid(62) };
    const { caller, ops } = makeCaller({
      replies: [[{ id: APPROVAL_ID, expiresAt: new Date() }]],
    });

    await caller.propose({ path: 'workItem.remove', args, risk: 'destructive' });

    expect(ops[0]?.values[0]?.fingerprint).toBe(fingerprintArgs(args));
    expect(ops[0]?.values[0]?.procedurePath).toBe('workItem.remove');
  });

  it('records the person the call will run as', async () => {
    const { caller, ops } = makeCaller(
      { replies: [[{ id: APPROVAL_ID, expiresAt: new Date() }]] },
      true,
    );
    await caller.propose({ path: 'workItem.remove', args: {}, risk: 'low' });

    // Not the agent, and not nobody: the member whose permissions bound it.
    expect(ops[0]?.values[0]?.userId).toBe(USER_ID);
    expect(ops[0]?.values[0]?.userId).not.toBe(OTHER_USER);
  });

  it('gives an approval a short life', async () => {
    const { caller, ops } = makeCaller({
      replies: [[{ id: APPROVAL_ID, expiresAt: new Date() }]],
    });
    await caller.propose({ path: 'workItem.remove', args: {}, risk: 'low' });

    const expiresAt = ops[0]?.values[0]?.expiresAt as Date;
    const minutes = (expiresAt.getTime() - Date.now()) / 60_000;
    // Long enough to read a diff and think; not sitting there tomorrow.
    expect(minutes).toBeGreaterThan(1);
    expect(minutes).toBeLessThanOrEqual(30);
  });

  it('refuses a risk level the metadata does not define', async () => {
    const { caller } = makeCaller({ replies: [[]] });
    await expect(
      // @ts-expect-error deliberately outside the enum
      caller.propose({ path: 'workItem.remove', args: {}, risk: 'catastrophic' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});
