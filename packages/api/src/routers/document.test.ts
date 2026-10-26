import { createInMemoryBus, topics } from '@sprintwire/realtime';
import type { RealtimeEvent } from '@sprintwire/realtime';
import { describe, expect, it } from 'vitest';

import { WORKSPACE_ID, createFakeDb, fakeContext, uuid } from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { documentRouter } from './document.js';

/**
 * Documents.
 *
 * Two clusters of risk, and neither is about the editor.
 *
 * **Tenancy through a polymorphic column.** `document_links.target_id` carries
 * no foreign key — it cannot, it points at seven different tables — so nothing
 * in the database stops a link to another workspace's work item. A backlink is a
 * read from the target's side, which means an unchecked link is a row that
 * appears on someone else's screen.
 *
 * **The tree.** A check constraint stops a document being its own parent and
 * nothing stops a longer cycle. Every row in a cycle is individually valid; what
 * breaks is the sidebar, for whoever opens the wiki next.
 */

const DOC_ID = uuid(30);
const PARENT_ID = uuid(31);
const CHILD_ID = uuid(32);
const TARGET_ID = uuid(33);

function makeCaller(options: Parameters<typeof createFakeDb>[0] = {}) {
  const fake = createFakeDb(options);
  const bus = createInMemoryBus();
  const announced: RealtimeEvent[] = [];
  return {
    ...fake,
    announced,
    async watchWorkspace() {
      await bus.subscribe(topics.workspace(WORKSPACE_ID), (event) => announced.push(event));
    },
    async watchDocument(id: string) {
      await bus.subscribe(topics.document(WORKSPACE_ID, id), (event) => announced.push(event));
    },
    caller: createCallerFactory(documentRouter)(fakeContext(fake.db, { bus })),
  };
}

describe('document.create', () => {
  it('creates a document and announces it', async () => {
    const harness = makeCaller({ replies: [[{ id: DOC_ID, title: 'Architecture' }]] });
    await harness.watchWorkspace();

    await expect(harness.caller.create({ title: 'Architecture' })).resolves.toEqual({
      id: DOC_ID,
      title: 'Architecture',
    });
    expect(harness.announced[0]).toMatchObject({ type: 'document.created' });
  });

  it('refuses a parent in another workspace', async () => {
    // The empty reply is what the policy produces for a row in another tenant.
    // Reported as NOT_FOUND for the same reason everywhere else: telling the
    // caller it exists would make ids probeable.
    const harness = makeCaller({ replies: [[]] });
    await expect(harness.caller.create({ title: 'x', parentId: PARENT_ID })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('scopes the insert to the caller’s workspace', async () => {
    const harness = makeCaller({ replies: [[{ id: DOC_ID, title: 'x' }]] });
    await harness.caller.create({ title: 'x' });

    const insert = harness.ops.find((op) => op.kind === 'insert');
    expect(insert?.values?.[0]).toMatchObject({ workspaceId: WORKSPACE_ID });
  });
});

describe('document.update', () => {
  it('refuses to make a document its own parent', async () => {
    const harness = makeCaller({ replies: [] });
    await expect(harness.caller.update({ id: DOC_ID, parentId: DOC_ID })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });

  it('refuses a move that would put a document inside its own subtree', async () => {
    // The cycle a check constraint cannot see: A under B under A. Every row
    // valid, the tree unwalkable.
    const harness = makeCaller({
      replies: [
        [{ id: CHILD_ID }], // the new parent exists
        [{ id: DOC_ID }], // …and the document is one of its ancestors
      ],
    });

    await expect(harness.caller.update({ id: DOC_ID, parentId: CHILD_ID })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });

  it('allows a move that does not create a cycle', async () => {
    const harness = makeCaller({
      replies: [
        [{ id: PARENT_ID }], // the new parent exists
        [], // the document is not among its ancestors
        [{ id: DOC_ID, title: 'Architecture' }],
      ],
    });

    await expect(harness.caller.update({ id: DOC_ID, parentId: PARENT_ID })).resolves.toMatchObject(
      { id: DOC_ID },
    );
  });

  it('reports a document in another workspace as not found', async () => {
    const harness = makeCaller({ replies: [[]] });
    await expect(harness.caller.update({ id: DOC_ID, title: 'x' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('document.delete', () => {
  it('re-parents the children rather than stranding them', async () => {
    // The column is ON DELETE SET NULL, which would drop a whole subtree at the
    // root of the wiki: the pages still exist and nobody can find them, which is
    // worse than either keeping or removing them.
    const harness = makeCaller({
      replies: [
        [{ id: DOC_ID, parentId: PARENT_ID }],
        [], // the re-parent
        [], // the soft delete
      ],
    });

    await harness.caller.delete({ id: DOC_ID });

    const updates = harness.ops.filter((op) => op.kind === 'update');
    expect(updates[0]?.set).toMatchObject({ parentId: PARENT_ID });
    expect(updates[1]?.set).toHaveProperty('deletedAt');
  });
});

describe('links', () => {
  it('refuses a link to a document in another workspace', async () => {
    // `target_id` is polymorphic and carries no foreign key, so this check is
    // the only thing between a link and someone else's documents.
    const harness = makeCaller({
      replies: [
        [{ id: DOC_ID }], // the document exists
        [], // the target does not, here
      ],
    });

    await expect(
      harness.caller.link({ documentId: DOC_ID, targetType: 'document', targetId: TARGET_ID }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('refuses a link to a channel the caller cannot see', async () => {
    // A private channel sits inside the workspace, so the policy alone would
    // allow it; the channel's own visibility rule is what refuses.
    const harness = makeCaller({ replies: [[{ id: DOC_ID }], []] });

    await expect(
      harness.caller.link({ documentId: DOC_ID, targetType: 'channel', targetId: TARGET_ID }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(harness.ops.some((op) => op.kind === 'insert')).toBe(false);
  });

  it('links another document in this workspace and announces it', async () => {
    const harness = makeCaller({
      replies: [[{ id: DOC_ID }], [{ id: TARGET_ID }], [{ id: uuid(40) }]],
    });
    await harness.watchDocument(DOC_ID);

    await harness.caller.link({
      documentId: DOC_ID,
      targetType: 'document',
      targetId: TARGET_ID,
      context: 'as described in the spec',
    });

    expect(harness.announced[0]).toMatchObject({
      type: 'document.linked',
      payload: { targetType: 'document', targetId: TARGET_ID },
    });
  });

  it('treats a repeated link as the same link', async () => {
    // Mentioning something twice in one document is not two links, and not an
    // error either.
    const harness = makeCaller({
      replies: [[{ id: DOC_ID }], [{ id: TARGET_ID }], []],
    });

    await expect(
      harness.caller.link({ documentId: DOC_ID, targetType: 'document', targetId: TARGET_ID }),
    ).resolves.toMatchObject({ id: null, documentId: DOC_ID });
  });

  it('reads backlinks from the target’s side', async () => {
    // The other half of "bidirectional": the row is written once, from the
    // document, and this is the read from the thing it points at.
    const harness = makeCaller({
      replies: [
        [
          {
            documentId: DOC_ID,
            title: 'Architecture',
            icon: null,
            context: null,
            createdAt: new Date(),
          },
        ],
      ],
    });

    const result = await harness.caller.backlinks({ targetType: 'document', targetId: TARGET_ID });
    expect(result.backlinks[0]).toMatchObject({ documentId: DOC_ID, title: 'Architecture' });
  });

  it('scopes every link query to the workspace', async () => {
    const harness = makeCaller({ replies: [[]] });
    await harness.caller.backlinks({ targetType: 'document', targetId: TARGET_ID });
    expect(harness.ops[0]?.where).toContain('"document_links"."workspace_id"');
  });
});

describe('collaborative state', () => {
  it('reports a document nobody has typed in as having no state', async () => {
    // Distinct from an error and from an empty buffer: the collaboration server
    // reads it as "start an empty room".
    const harness = makeCaller({ replies: [[{ state: null, version: 0 }]] });
    await expect(harness.caller.loadState({ id: DOC_ID })).resolves.toEqual({
      state: null,
      version: 0,
    });
  });

  it('refuses to load a document from another workspace', async () => {
    const harness = makeCaller({ replies: [[]] });
    await expect(harness.caller.loadState({ id: DOC_ID })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('writes the state and its text mirror together', async () => {
    // A `plaintext` that disagrees with the state beside it is what makes search
    // return a document for a word deleted from it an hour ago.
    const harness = makeCaller({ replies: [[{ id: DOC_ID, version: 4 }]] });

    await harness.caller.saveState({
      id: DOC_ID,
      state: new Uint8Array([1, 2, 3]),
      plaintext: 'the merged text',
    });

    const update = harness.ops.find((op) => op.kind === 'update');
    expect(update?.set).toMatchObject({ plaintext: 'the merged text' });
    expect(update?.set).toHaveProperty('ydocState');
  });

  it('refuses to save into another workspace', async () => {
    const harness = makeCaller({ replies: [[]] });
    await expect(
      harness.caller.saveState({ id: DOC_ID, state: new Uint8Array([1]), plaintext: '' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('announces a save on the workspace rather than the document', async () => {
    // Everyone in the room is already converging through the collaboration
    // socket. The people who need this are looking at a list or a backlink
    // somewhere else, and they are not in the room.
    const harness = makeCaller({ replies: [[{ id: DOC_ID, version: 2 }]] });
    await harness.watchWorkspace();

    await harness.caller.saveState({ id: DOC_ID, state: new Uint8Array([1]), plaintext: 'x' });

    expect(harness.announced[0]).toMatchObject({ type: 'document.saved' });
  });
});
