import { describe, expect, it } from 'vitest';

import { WORKSPACE_ID, createFakeDb, fakeContext, uuid } from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { teamRouter } from './team.js';

/**
 * Teams.
 *
 * A team is an organisational grouping and grants nothing, which is the thing
 * most likely to be misremembered later — so the tests worth having are about
 * tenancy, not about access: this router takes two ids on some calls, and
 * tenancy is never inferred from an id.
 */

const TEAM_ID = uuid(100);
const MEMBER_USER = uuid(101);

function teamRow(over: Record<string, unknown> = {}) {
  return {
    id: TEAM_ID,
    name: 'Platform',
    description: null,
    color: null,
    leadId: null,
    createdAt: new Date('2026-01-01'),
    ...over,
  };
}

function makeCaller(replies: readonly (readonly Record<string, unknown>[])[] = []) {
  const fake = createFakeDb({ role: 'admin', replies });
  return { ...fake, caller: createCallerFactory(teamRouter)(fakeContext(fake.db)) };
}

describe('listing', () => {
  it('counts members in one grouped query, not one per team', async () => {
    // Twenty teams should not cost twenty round trips to render a settings
    // page, and the shape that produces that is easy to reach for.
    const { caller, ops } = makeCaller([
      [teamRow(), teamRow({ id: uuid(102), name: 'Design' })],
      [{ teamId: TEAM_ID, members: 3 }],
    ]);
    const { teams } = await caller.list({});

    expect(ops).toHaveLength(2);
    // The grouping is the thing being asserted, not merely tolerated.
    expect(ops[1]?.groupBy).toContain('"team_members"."team_id"');
    expect(teams[0]).toMatchObject({ memberCount: 3 });
    expect(teams[1]).toMatchObject({ memberCount: 0 });
  });

  it('asks nothing further when there are no teams', async () => {
    const { caller, ops } = makeCaller([[]]);
    await caller.list({});
    expect(ops).toHaveLength(1);
  });
});

describe('membership', () => {
  it('checks the team belongs to this workspace before adding anyone', async () => {
    // The call carries two ids. Without this, a team id from another workspace
    // would take a member row with it.
    const { caller } = makeCaller([[]]);
    await expect(caller.addMember({ teamId: TEAM_ID, userId: MEMBER_USER })).rejects.toMatchObject({
      cause: { code: 'NOT_FOUND' },
    });
  });

  it('treats adding an existing member as the state that was asked for', async () => {
    const { caller, ops } = makeCaller([[{ id: TEAM_ID }], []]);
    await caller.addMember({ teamId: TEAM_ID, userId: MEMBER_USER });

    const insert = ops.find((op) => op.kind === 'insert');
    expect(insert?.onConflict).toBeTruthy();
    expect(insert?.values[0]).toMatchObject({ workspaceId: WORKSPACE_ID });
  });

  it('does not fail on removing somebody who was never in the team', async () => {
    // The caller asked for "not in this team", and that is true either way.
    const { caller } = makeCaller([[]]);
    await expect(caller.removeMember({ teamId: TEAM_ID, userId: MEMBER_USER })).resolves.toEqual({
      ok: true,
    });
  });
});

describe('deleting a team', () => {
  it('is soft, so a project pointing at it keeps its history', async () => {
    const { caller, ops } = makeCaller([[{ id: TEAM_ID }]]);
    await caller.remove({ id: TEAM_ID });
    expect(ops[0]?.set?.deletedAt).toBeInstanceOf(Date);
  });

  it('refuses a team from another workspace', async () => {
    const { caller } = makeCaller([[]]);
    await expect(caller.remove({ id: TEAM_ID })).rejects.toMatchObject({
      cause: { code: 'NOT_FOUND' },
    });
  });
});
