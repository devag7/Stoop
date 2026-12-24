import { describe, expect, it } from 'vitest';
import {
  OTHER_WORKSPACE_ID,
  USER_ID,
  WORKSPACE_ID,
  createFakeDb,
  fakeContext,
  uuid,
} from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { EXPORT_NOTES, EXPORT_PAGE_SIZE } from './workspace-export.js';
import { workspaceRouter } from './workspace.js';

/**
 * "Download a copy" hands one person most of a workspace in a file, so the
 * guarantees worth pinning are the ones about who and what:
 *
 *  - owners and admins only; members, guests and every agent are refused
 *    before anything is read;
 *  - one workspace, the one the request is scoped to;
 *  - nothing deleted, no private conversations, no secrets.
 */

type Options = Parameters<typeof createFakeDb>[0];

function makeCaller(options: Options = {}, actor: { kind?: 'human' | 'agent' } = {}) {
  const fake = createFakeDb(options);
  const ctx = fakeContext(fake.db, { actor });
  return { ...fake, caller: createCallerFactory(workspaceRouter)(ctx) };
}

const workspaceRow = { name: 'Acme', slug: 'acme', createdAt: new Date('2026-01-01') };
const memberRow = {
  userId: USER_ID,
  name: 'Dev',
  displayName: null,
  email: 'dev@example.com',
  role: 'owner',
  joinedAt: new Date('2026-01-01'),
  deactivatedAt: null,
};
const channelRow = {
  id: uuid(10),
  name: 'general',
  topic: null,
  description: null,
  archivedAt: null,
  createdAt: new Date('2026-01-01'),
};
const documentRow = {
  id: uuid(20),
  parentId: null,
  title: 'Plan',
  content: 'Ship it',
  archivedAt: null,
  updatedAt: new Date('2026-01-02'),
};
const fileRow = {
  id: uuid(30),
  attachedTo: 'message',
  attachedToId: uuid(40),
  fileName: 'a.png',
  mimeType: 'image/png',
  sizeBytes: 10,
  createdAt: new Date('2026-01-02'),
};

function messageRow(n: number) {
  return {
    id: uuid(1000 + n),
    channelId: uuid(10),
    threadParentId: null,
    kind: 'user',
    authorId: USER_ID,
    authorName: 'Dev',
    text: `message ${n}`,
    createdAt: new Date('2026-01-03'),
    editedAt: null,
    cursorAt: '2026-01-03T00:00:00.000Z',
  };
}

const fullReplies = [[workspaceRow], [memberRow], [channelRow], [documentRow], [fileRow]];

describe('who can download a copy', () => {
  for (const role of ['member', 'guest'] as const) {
    it(`refuses a ${role}, before reading anything`, async () => {
      const { caller, queriesRun } = makeCaller({ role });

      await expect(caller.exportData({})).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(caller.exportMessages({})).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(queriesRun()).toBe(0);
    });
  }

  it('refuses an agent even when it acts for an owner', async () => {
    const { caller, queriesRun } = makeCaller({ role: 'owner' }, { kind: 'agent' });

    await expect(caller.exportData({})).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(queriesRun()).toBe(0);
  });

  it('tells a non-member the workspace does not exist', async () => {
    const { caller, queriesRun } = makeCaller({ member: false });

    await expect(caller.exportData({ workspaceId: OTHER_WORKSPACE_ID })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(queriesRun()).toBe(0);
  });

  it('lets an admin and an owner through', async () => {
    for (const role of ['admin', 'owner'] as const) {
      const { caller } = makeCaller({ role, replies: fullReplies });
      const result = await caller.exportData({});
      expect(result.workspace.slug).toBe('acme');
    }
  });
});

describe('workspace.exportData', () => {
  it('reads only the scoped workspace, in every table', async () => {
    const { caller, ops } = makeCaller({ replies: fullReplies });

    await caller.exportData({});

    expect(ops.map((op) => op.table)).toEqual([
      'workspaces',
      'members',
      'channels',
      'documents',
      'attachments',
    ]);
    for (const op of ops) {
      expect(op.params).toContain(WORKSPACE_ID);
      expect(op.params).not.toContain(OTHER_WORKSPACE_ID);
    }
  });

  it('leaves out deleted rows, private conversations and storage details', async () => {
    const { caller, ops } = makeCaller({ replies: fullReplies });

    const result = await caller.exportData({});
    const [workspace, people, channels, docs, files] = ops;

    expect(workspace?.where).toContain('"workspaces"."deleted_at" is null');
    expect(people?.where).toContain('"users"."deleted_at" is null');
    expect(channels?.where).toContain('"channels"."deleted_at" is null');
    expect(channels?.where).toMatch(/"channels"\."type" = \$\d/);
    expect(channels?.params).toContain('public');
    expect(docs?.where).toContain('"documents"."deleted_at" is null');
    expect(files?.where).toContain('"attachments"."deleted_at" is null');
    expect(files?.where).toContain('"messages"."deleted_at" is null');

    // Names and sizes, never where the bytes live or a link to them.
    expect(files?.columns).not.toContain('storageKey');
    expect(files?.columns).not.toContain('storageBucket');
    expect(Object.keys(result.attachments[0] ?? {})).not.toContain('url');
    // The document's text, never its raw collaborative state.
    expect(docs?.columns).not.toContain('ydocState');

    expect(result.notes).toEqual(EXPORT_NOTES);
  });

  it('reads only the tables the file describes, never tokens, keys, invitations or audit rows', async () => {
    const { caller, ops } = makeCaller({ replies: fullReplies });
    await caller.exportData({});

    const touched = new Set(ops.flatMap((op) => [op.table, ...op.joins.map((join) => join.table)]));
    expect([...touched].sort()).toEqual([
      'attachments',
      'channels',
      'documents',
      'members',
      'users',
      'workspaces',
    ]);
  });

  it('falls back to the full name when there is no display name', async () => {
    const { caller } = makeCaller({ replies: fullReplies });
    const result = await caller.exportData({});

    expect(result.members[0]).toMatchObject({ displayName: 'Dev', email: 'dev@example.com' });
    expect(result.members[0]).not.toHaveProperty('name');
  });
});

describe('workspace.exportMessages', () => {
  it('reads public, undeleted messages of the scoped workspace, newest first', async () => {
    const { caller, ops } = makeCaller({ replies: [[messageRow(1)]] });

    const result = await caller.exportMessages({});
    const read = ops[0];

    expect(read?.table).toBe('messages');
    expect(read?.params).toContain(WORKSPACE_ID);
    expect(read?.params).toContain('public');
    expect(read?.where).toContain('"messages"."deleted_at" is null');
    expect(read?.where).toContain('"channels"."deleted_at" is null');
    expect(read?.orderBy[0]).toContain('desc');
    expect(read?.limit).toBe(EXPORT_PAGE_SIZE + 1);

    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]).not.toHaveProperty('cursorAt');
    expect(result.nextCursor).toBeNull();
  });

  it('hands back a cursor when there is another page, and pages from it', async () => {
    const full = Array.from({ length: EXPORT_PAGE_SIZE + 1 }, (_, n) => messageRow(n));
    const { caller, ops } = makeCaller({ replies: [full, []] });

    const first = await caller.exportMessages({});
    expect(first.messages).toHaveLength(EXPORT_PAGE_SIZE);
    expect(first.nextCursor).toEqual({
      at: '2026-01-03T00:00:00.000Z',
      id: messageRow(EXPORT_PAGE_SIZE - 1).id,
    });

    if (!first.nextCursor) throw new Error('expected a cursor');
    await caller.exportMessages({ cursor: first.nextCursor });
    expect(ops[1]?.params).toContain('2026-01-03T00:00:00.000Z');
    expect(ops[1]?.params).toContain(first.nextCursor.id);
  });
});
