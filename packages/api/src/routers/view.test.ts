import { describe, expect, it } from 'vitest';

import { USER_ID, createFakeDb, fakeContext, uuid } from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { viewRouter } from './view.js';

/**
 * Saved views, and who may see or change one.
 *
 * `is_shared` is the whole access model, and row-level security cannot enforce
 * it — a private view sits inside the workspace boundary the policy scopes to,
 * exactly like a private channel. So the assertion worth making on every read
 * is "is the predicate actually in this query".
 */

const VIEW_ID = uuid(90);
const OTHER_USER = uuid(91);

function viewRow(over: Record<string, unknown> = {}) {
  return {
    id: VIEW_ID,
    projectId: null,
    ownerId: USER_ID,
    name: 'My P1s',
    description: null,
    icon: null,
    layout: 'board',
    filters: {},
    display: {},
    isShared: false,
    isDefault: false,
    sortOrder: 0,
    createdAt: new Date('2026-01-01'),
    ...over,
  };
}

function makeCaller(
  replies: readonly (readonly Record<string, unknown>[])[] = [],
  role = 'member',
) {
  const fake = createFakeDb({ role: role as never, replies });
  return { ...fake, caller: createCallerFactory(viewRouter)(fakeContext(fake.db)) };
}

describe('who can see a view', () => {
  it('carries the visibility predicate on the list query', async () => {
    // Without it, every private view in the workspace is readable by everyone
    // in the workspace, and the query would look completely ordinary.
    const { caller, ops } = makeCaller([[]]);
    await caller.list({});

    expect(ops[0]?.where).toContain('is_shared');
    expect(ops[0]?.where).toContain('owner_id');
  });
});

describe('creating one', () => {
  it('owns it to the caller, whatever was asked for', async () => {
    // A view that could name another owner is a way to write into somebody
    // else's private list. No input names one, and this proves it.
    const { caller, ops } = makeCaller([[viewRow()]]);
    await caller.create({ name: 'My P1s', filters: { priority: ['urgent'] } });

    expect(ops[0]?.values[0]).toMatchObject({ ownerId: USER_ID });
  });

  it('keeps filters as given, without interpreting them', async () => {
    // The server does not know what a filter means, deliberately. A schema
    // here would be a second definition of the query language.
    const { caller, ops } = makeCaller([[viewRow()]]);
    const filters = { state: ['unstarted'], assignee: ['me'], nested: { deep: true } };
    await caller.create({ name: 'Mine', filters });

    expect(ops[0]?.values[0]?.filters).toEqual(filters);
  });
});

describe('changing one', () => {
  it('only ever matches a view the caller owns', async () => {
    const { caller, ops } = makeCaller([[viewRow({ name: 'Renamed' })]]);
    await caller.update({ id: VIEW_ID, name: 'Renamed' });

    const update = ops.find((op) => op.kind === 'update');
    expect(update?.params).toContain(USER_ID);
  });

  it('reports a view owned by somebody else as not found', async () => {
    // NOT_FOUND, not FORBIDDEN — the rule the rest of the product follows, so
    // an id cannot be used to discover whose private views exist.
    const { caller } = makeCaller([[]]);
    await expect(caller.update({ id: VIEW_ID, name: 'Renamed' })).rejects.toMatchObject({
      cause: { code: 'NOT_FOUND' },
    });
  });

  it('refuses an update that names nothing to change', async () => {
    const { caller } = makeCaller([]);
    await expect(caller.update({ id: VIEW_ID })).rejects.toMatchObject({
      cause: { code: 'VALIDATION_FAILED' },
    });
  });
});

describe('deleting one', () => {
  it('lets a member delete only their own', async () => {
    const { caller, ops } = makeCaller([[{ id: VIEW_ID }]], 'member');
    await caller.remove({ id: VIEW_ID });

    const update = ops.find((op) => op.kind === 'update');
    expect(update?.where).toContain('owner_id');
    expect(update?.where).not.toContain('is_shared');
  });

  it('lets an admin clear away a shared view', async () => {
    // Shared views are project furniture and outlive whoever made them.
    const { caller, ops } = makeCaller([[{ id: VIEW_ID }]], 'admin');
    await caller.remove({ id: VIEW_ID });

    const update = ops.find((op) => op.kind === 'update');
    expect(update?.where).toContain('is_shared');
  });

  it('still keeps an admin out of somebody’s private view', async () => {
    // The predicate is "mine OR shared", never "anything". Being an admin is
    // not a reason to reach into a personal list.
    const { caller, ops } = makeCaller([[{ id: VIEW_ID }]], 'admin');
    await caller.remove({ id: VIEW_ID });

    const update = ops.find((op) => op.kind === 'update');
    expect(update?.where).toContain('owner_id');
    expect(update?.params).toContain(USER_ID);
    expect(update?.params).not.toContain(OTHER_USER);
  });

  it('is a soft delete, so a shared view can be recovered', async () => {
    const { caller, ops } = makeCaller([[{ id: VIEW_ID }]]);
    await caller.remove({ id: VIEW_ID });

    const update = ops.find((op) => op.kind === 'update');
    expect(update?.set?.deletedAt).toBeInstanceOf(Date);
  });
});
