import { describe, expect, it } from 'vitest';
import {
  OTHER_PROJECT_ID,
  PROJECT_ID,
  WORKSPACE_ID,
  createFakeDb,
  fakeContext,
  uuid,
} from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { labelRouter } from './label.js';

/**
 * Labels.
 *
 * The interesting property is uniqueness, and it is interesting precisely
 * because the database cannot express it. `labels_project_name_uq` covers
 * (project_id, name), but a workspace-wide label has `project_id IS NULL`, and
 * Postgres treats NULLs as distinct — so the index accepts two workspace labels
 * both called "bug" without complaint. The check therefore lives in the router,
 * and these tests are what stop it being "simplified" back out.
 */

const LABEL_ID = uuid(40);
const EXISTING_LABEL_ID = uuid(41);

function makeCaller(options: Parameters<typeof createFakeDb>[0] = {}) {
  const fake = createFakeDb(options);
  return { ...fake, caller: createCallerFactory(labelRouter)(fakeContext(fake.db)) };
}

describe('workspace-wide uniqueness', () => {
  it('looks for a clash with `project_id IS NULL`, which no unique index can do', async () => {
    const { caller, ops } = makeCaller({
      replies: [[], [], [{ id: LABEL_ID, name: 'bug' }]],
    });

    await caller.create({ name: 'bug' });

    const clash = ops[0];
    expect(clash?.table).toBe('labels');
    expect(clash?.where).toContain('"labels"."project_id" is null');
    expect(clash?.where).not.toMatch(/"labels"\."project_id" = \$\d/);
    expect(clash?.params).toContain(WORKSPACE_ID);
    expect(clash?.params).toContain('bug');
  });

  it('refuses a second workspace-wide label with the same name', async () => {
    const { caller, queriesRun } = makeCaller({
      replies: [[{ id: EXISTING_LABEL_ID }]],
    });

    const attempt = caller.create({ name: 'bug' });

    await expect(attempt).rejects.toMatchObject({
      cause: { code: 'CONFLICT', details: { name: 'bug', labelId: EXISTING_LABEL_ID } },
    });
    // The message names the scope, because "bug" may legitimately exist in a
    // project at the same time.
    await expect(attempt).rejects.toThrow(/already exists in this workspace/);
    expect(queriesRun()).toBe(1);
  });

  it('scopes the clash check to the project when one is given', async () => {
    const { caller, ops } = makeCaller({
      replies: [
        [{ id: PROJECT_ID }], // the project exists in this workspace
        [], // no clash
        [], // nothing to sort after
        [{ id: LABEL_ID, name: 'bug' }],
      ],
    });

    await caller.create({ projectId: PROJECT_ID, name: 'bug' });

    const clash = ops[1];
    expect(clash?.where).toMatch(/"labels"\."project_id" = \$\d/);
    expect(clash?.where).not.toContain('"labels"."project_id" is null');
    expect(clash?.params).toContain(PROJECT_ID);
  });

  it('lets a project reuse a name that a workspace-wide label already has', async () => {
    // Different scopes, different rows. The clash query for the project scope
    // must not see the workspace-wide "bug", or every shared name becomes
    // unusable inside every project.
    const { caller } = makeCaller({
      replies: [[{ id: PROJECT_ID }], [], [], [{ id: LABEL_ID, name: 'bug' }]],
    });

    await expect(caller.create({ projectId: PROJECT_ID, name: 'bug' })).resolves.toEqual({
      id: LABEL_ID,
      name: 'bug',
    });
  });

  it('names the project in the message when the clash is a project label', async () => {
    const { caller } = makeCaller({
      replies: [[{ id: PROJECT_ID }], [{ id: EXISTING_LABEL_ID }]],
    });

    await expect(caller.create({ projectId: PROJECT_ID, name: 'bug' })).rejects.toThrow(
      /already exists in this project/,
    );
  });
});

describe('label.create', () => {
  it('will not attach a label to a project from another workspace', async () => {
    const { caller, queriesRun } = makeCaller({ replies: [[]] });

    await expect(caller.create({ projectId: OTHER_PROJECT_ID, name: 'bug' })).rejects.toMatchObject(
      { cause: { code: 'NOT_FOUND' } },
    );
    // Rejected on the project lookup, before the clash check or the insert.
    expect(queriesRun()).toBe(1);
  });

  it('appends after the last label in the workspace', async () => {
    const { caller, ops } = makeCaller({
      replies: [[], [{ sortOrder: 2048 }], [{ id: LABEL_ID, name: 'bug' }]],
    });

    await caller.create({ name: 'bug' });

    expect(ops[2]?.values[0]).toMatchObject({
      workspaceId: WORKSPACE_ID,
      name: 'bug',
      sortOrder: 3072,
      projectId: undefined,
    });
  });
});

describe('label.delete', () => {
  it('is a real delete — a label has no history worth keeping', async () => {
    const { caller, ops } = makeCaller({ replies: [[{ id: LABEL_ID }]] });

    await expect(caller.delete({ id: LABEL_ID })).resolves.toEqual({ id: LABEL_ID });

    expect(ops[0]?.kind).toBe('delete');
    expect(ops[0]?.params).toContain(WORKSPACE_ID);
  });

  it('will not delete a label belonging to another workspace', async () => {
    const { caller } = makeCaller({ replies: [[]] });

    await expect(caller.delete({ id: LABEL_ID })).rejects.toMatchObject({
      cause: { code: 'NOT_FOUND' },
    });
  });
});
