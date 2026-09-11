import {
  type SQL,
  and,
  asc,
  desc,
  documentLinks,
  documents,
  eq,
  isNull,
  projects,
  sql,
  workItems,
} from '@sprintwire/db';
import { topics } from '@sprintwire/realtime';
import { errors } from '@sprintwire/shared';
import { z } from 'zod';
import { router, workspaceProcedure } from '../trpc.js';

/**
 * Collaborative documents, and the links out of them.
 *
 * ## Two representations, one of them authoritative
 *
 * `ydoc_state` is the document: the merged binary Yjs update that every editor
 * converges on. `plaintext` is a lossy mirror the persistence hook regenerates
 * on save, so Postgres full-text search, the embedding pipeline and AI context
 * have something to read. Nothing reconstructs a document from `plaintext` —
 * it has lost the structure, the marks and every concurrent edit that had not
 * yet merged when it was written.
 *
 * ## Why the collaboration server comes through here
 *
 * Hocuspocus holds the live document in memory and persists it on a debounce.
 * The obvious shape is to give it a database handle and let it write directly.
 * That would be a second path to the data — the thing this project does not
 * have — and the cost is not hypothetical: `documents` is under row-level
 * security, so a writer without a workspace-scoped transaction is refused by the
 * policy, and the fix would be to hand it a connection that bypasses the policy.
 * That connection is exactly what must not exist.
 *
 * So `loadState` and `saveState` are ordinary procedures. They are unusual only
 * in dealing in bytes, and in being the two the editor calls on the caller's
 * behalf rather than the caller calling them directly.
 */

const uuid = z.string().uuid();

const linkTarget = z.enum([
  'document',
  'work_item',
  'message',
  'channel',
  'project',
  'cycle',
  'goal',
]);

/** Columns safe to return on a list. Deliberately not `ydocState`. */
const summary = {
  id: documents.id,
  title: documents.title,
  icon: documents.icon,
  projectId: documents.projectId,
  parentId: documents.parentId,
  sortOrder: documents.sortOrder,
  ydocVersion: documents.ydocVersion,
  archivedAt: documents.archivedAt,
  createdById: documents.createdById,
  lastEditedById: documents.lastEditedById,
  lastEditedAt: documents.lastEditedAt,
  createdAt: documents.createdAt,
  updatedAt: documents.updatedAt,
};

export const documentRouter = router({
  list: workspaceProcedure
    .meta({
      permission: 'document:read',
      ai: {
        expose: true,
        description:
          'List documents as a flat array with their parent ids, newest first. Pass a projectId for one project’s documents, or omit it for the workspace wiki. Use this to find a document id before reading or editing it.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        projectId: uuid.optional(),
        /** Workspace-level pages only — the wiki, rather than a project's docs. */
        workspaceOnly: z.boolean().default(false),
        includeArchived: z.boolean().default(false),
        limit: z.number().int().min(1).max(200).default(100),
      }),
    )
    .query(async ({ ctx, input }) => {
      const where: SQL[] = [
        eq(documents.workspaceId, ctx.workspace.id),
        isNull(documents.deletedAt),
      ];

      if (input.workspaceOnly) where.push(isNull(documents.projectId));
      else if (input.projectId) where.push(eq(documents.projectId, input.projectId));
      if (!input.includeArchived) where.push(isNull(documents.archivedAt));

      const rows = await ctx.db
        .select(summary)
        .from(documents)
        .where(and(...where))
        .orderBy(asc(documents.sortOrder), desc(documents.updatedAt))
        .limit(input.limit);

      return { documents: rows };
    }),

  byId: workspaceProcedure
    .meta({
      permission: 'document:read',
      ai: {
        expose: true,
        description:
          'Fetch one document’s title, metadata and plain-text content, plus what it links to. The text is a mirror of the collaborative document and is what to read when answering questions about what a document says.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .query(async ({ ctx, input }) => {
      const [found] = await ctx.db
        .select({ ...summary, plaintext: documents.plaintext })
        .from(documents)
        .where(
          and(
            eq(documents.id, input.id),
            eq(documents.workspaceId, ctx.workspace.id),
            isNull(documents.deletedAt),
          ),
        )
        .limit(1);

      if (!found) throw errors.notFound('document');

      const links = await ctx.db
        .select({
          id: documentLinks.id,
          targetType: documentLinks.targetType,
          targetId: documentLinks.targetId,
          context: documentLinks.context,
        })
        .from(documentLinks)
        .where(
          and(
            eq(documentLinks.documentId, input.id),
            eq(documentLinks.workspaceId, ctx.workspace.id),
          ),
        );

      return { ...found, links };
    }),

  create: workspaceProcedure
    .meta({
      permission: 'document:create',
      ai: {
        expose: true,
        description:
          'Create an empty document. Pass a parentId to nest it under another, or a projectId to file it under a project. The body is written collaboratively afterwards, so this returns a document with no content.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        title: z.string().trim().min(1).max(200).default('Untitled'),
        projectId: uuid.optional(),
        parentId: uuid.optional(),
        icon: z.string().trim().max(16).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // A parent from another workspace would build a tree spanning two
      // tenants. The policy would refuse the read, so this is the error the
      // caller should actually see.
      if (input.parentId) await assertDocumentExists(ctx, input.parentId);
      if (input.projectId) await assertProjectExists(ctx, input.projectId);

      const [created] = await ctx.db
        .insert(documents)
        .values({
          workspaceId: ctx.workspace.id,
          title: input.title,
          ...(input.projectId ? { projectId: input.projectId } : {}),
          ...(input.parentId ? { parentId: input.parentId } : {}),
          ...(input.icon ? { icon: input.icon } : {}),
          createdById: ctx.actor.userId,
        })
        .returning({ id: documents.id, title: documents.title });

      if (!created) throw errors.internal('document insert returned no row');

      ctx.emit({
        topic: topics.workspace(ctx.workspace.id),
        type: 'document.created',
        payload: { id: created.id, title: created.title, projectId: input.projectId ?? null },
      });

      return created;
    }),

  update: workspaceProcedure
    .meta({
      permission: 'document:update',
      ai: {
        expose: true,
        description:
          'Rename a document, change its icon, move it under a different parent, or archive it. This does not touch the body — the body is edited collaboratively.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        title: z.string().trim().min(1).max(200).optional(),
        icon: z.string().trim().max(16).nullable().optional(),
        parentId: uuid.nullable().optional(),
        archived: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (input.parentId) {
        if (input.parentId === input.id) {
          throw errors.conflict('A document cannot be its own parent.');
        }
        await assertDocumentExists(ctx, input.parentId);
        await assertNotADescendant(ctx, input.id, input.parentId);
      }

      const [updated] = await ctx.db
        .update(documents)
        .set({
          ...(input.title !== undefined ? { title: input.title, embedding: null } : {}),
          ...(input.icon !== undefined ? { icon: input.icon } : {}),
          ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
          ...(input.archived !== undefined
            ? { archivedAt: input.archived ? new Date() : null }
            : {}),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(documents.id, input.id),
            eq(documents.workspaceId, ctx.workspace.id),
            isNull(documents.deletedAt),
          ),
        )
        .returning({ id: documents.id, title: documents.title });

      if (!updated) throw errors.notFound('document');

      ctx.emit({
        topic: topics.document(ctx.workspace.id, updated.id),
        type: 'document.updated',
        payload: { id: updated.id, title: updated.title },
      });

      return updated;
    }),

  delete: workspaceProcedure
    .meta({
      permission: 'document:delete',
      ai: {
        expose: true,
        description:
          'Delete a document. Its children are kept and re-parented to its own parent, so nothing disappears with it. Prefer update with archived:true unless the caller really means to remove it.',
        mutation: true,
        risk: 'destructive',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      const [found] = await ctx.db
        .select({ id: documents.id, parentId: documents.parentId })
        .from(documents)
        .where(
          and(
            eq(documents.id, input.id),
            eq(documents.workspaceId, ctx.workspace.id),
            isNull(documents.deletedAt),
          ),
        )
        .limit(1);

      if (!found) throw errors.notFound('document');

      // Children move up rather than vanishing. The column is `ON DELETE SET
      // NULL`, which would strand a whole subtree at the root of the wiki — the
      // pages are still there, but nobody can find them, which is worse than
      // either keeping or deleting them.
      await ctx.db
        .update(documents)
        .set({ parentId: found.parentId })
        .where(and(eq(documents.parentId, input.id), eq(documents.workspaceId, ctx.workspace.id)));

      await ctx.db
        .update(documents)
        .set({ deletedAt: new Date() })
        .where(and(eq(documents.id, input.id), eq(documents.workspaceId, ctx.workspace.id)));

      ctx.emit({
        topic: topics.workspace(ctx.workspace.id),
        type: 'document.deleted',
        payload: { id: input.id },
      });

      return { id: input.id };
    }),

  /* ------------------------------------------------------------------------ */
  /*  Collaborative state                                                      */
  /* ------------------------------------------------------------------------ */

  /**
   * The Yjs state, for the collaboration server to load a room from.
   *
   * Called by Hocuspocus on the caller's behalf rather than by a client — a
   * browser has no use for the binary, and the editor gets its content over the
   * collaboration socket. It is a procedure because that is the only way to
   * reach `documents` at all: the table is under row-level security, and a
   * handle that could read it outside a workspace-scoped transaction is exactly
   * the second path this project does not have.
   */
  loadState: workspaceProcedure
    .meta({
      permission: 'document:read',
      // Not exposed: a model has no use for a CRDT blob, and `byId` gives it the
      // text. A tool that returns megabytes of binary is a tool that will be
      // called once and never usefully.
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .query(async ({ ctx, input }) => {
      const [found] = await ctx.db
        .select({ state: documents.ydocState, version: documents.ydocVersion })
        .from(documents)
        .where(
          and(
            eq(documents.id, input.id),
            eq(documents.workspaceId, ctx.workspace.id),
            isNull(documents.deletedAt),
          ),
        )
        .limit(1);

      if (!found) throw errors.notFound('document');

      // `null` for a document nobody has typed in yet. The collaboration server
      // reads that as "start an empty room", which is different from an error
      // and different from an empty buffer.
      return { state: found.state ?? null, version: found.version };
    }),

  /**
   * Persist a merged Yjs state, and the text mirror alongside it.
   *
   * Both in one statement on purpose: a `plaintext` that does not match the
   * `ydoc_state` beside it is what makes search return a document for a word
   * that was deleted from it an hour ago.
   */
  saveState: workspaceProcedure
    .meta({ permission: 'document:update' })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        /**
         * The merged document, as the collaboration server encoded it.
         *
         * `z.custom` rather than `z.instanceof`: TypeScript 5.7 made typed
         * arrays generic over their buffer, and `Yjs` hands back a
         * `Uint8Array<ArrayBufferLike>` while `z.instanceof` narrows to
         * `Uint8Array<ArrayBuffer>`. Naming the wider type here is more honest
         * than casting at the one call site that has the bytes.
         */
        state: z.custom<Uint8Array<ArrayBufferLike>>(
          (value) => value instanceof Uint8Array,
          'expected the encoded document state',
        ),
        /** The lossy mirror, for search and embeddings. */
        plaintext: z.string().max(2_000_000),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const [updated] = await ctx.db
        .update(documents)
        .set({
          ydocState: Buffer.from(input.state),
          // Incremented in the database rather than read-then-written: two
          // collaboration servers saving the same room would otherwise both
          // read the same version and both write it back.
          ydocVersion: sql`${documents.ydocVersion} + 1`,
          plaintext: input.plaintext,
          // Collaboration saves every few seconds, mostly with the same text.
          // Only a real change makes the stored vector stale.
          embedding: sql`case when ${documents.plaintext} is distinct from ${input.plaintext} then null else ${documents.embedding} end`,
          lastEditedById: ctx.actor.userId,
          lastEditedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(documents.id, input.id),
            eq(documents.workspaceId, ctx.workspace.id),
            isNull(documents.deletedAt),
          ),
        )
        .returning({ id: documents.id, version: documents.ydocVersion });

      if (!updated) throw errors.notFound('document');

      // Announced on the workspace topic, not the document's own.
      //
      // Everyone editing the document is already converging through the
      // collaboration socket — telling them again would be noise. The people who
      // need this are the ones looking at a list or a backlink somewhere else,
      // and they are not in the room.
      ctx.emit({
        topic: topics.workspace(ctx.workspace.id),
        type: 'document.saved',
        payload: { id: updated.id, version: updated.version },
      });

      return updated;
    }),

  /* ------------------------------------------------------------------------ */
  /*  Links                                                                    */
  /* ------------------------------------------------------------------------ */

  link: workspaceProcedure
    .meta({
      permission: 'document:update',
      ai: {
        expose: true,
        description:
          'Link a document to a work item or another entity. The link is readable from both ends, so the work item shows the document too. Use this after mentioning something in a document.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        documentId: uuid,
        targetType: linkTarget,
        targetId: uuid,
        /** Surrounding text, captured for the backlink preview. */
        context: z.string().trim().max(500).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertDocumentExists(ctx, input.documentId);
      // `target_id` is polymorphic and therefore carries no foreign key. Which
      // means nothing stops a link to another tenant's work item except this —
      // and a backlink is a read of the target's side, so an unchecked link is a
      // row that surfaces on someone else's screen.
      if (input.targetType === 'work_item') await assertWorkItemExists(ctx, input.targetId);
      if (input.targetType === 'document') await assertDocumentExists(ctx, input.targetId);
      if (input.targetType === 'project') await assertProjectExists(ctx, input.targetId);

      const [created] = await ctx.db
        .insert(documentLinks)
        .values({
          workspaceId: ctx.workspace.id,
          documentId: input.documentId,
          targetType: input.targetType,
          targetId: input.targetId,
          ...(input.context ? { context: input.context } : {}),
          createdById: ctx.actor.userId,
        })
        // Linking the same thing twice is what happens when someone mentions it
        // twice in one document. Not an error, and not a second row.
        .onConflictDoNothing({
          target: [documentLinks.documentId, documentLinks.targetType, documentLinks.targetId],
        })
        .returning({ id: documentLinks.id });

      ctx.emit({
        topic: topics.document(ctx.workspace.id, input.documentId),
        type: 'document.linked',
        payload: {
          documentId: input.documentId,
          targetType: input.targetType,
          targetId: input.targetId,
        },
      });

      return { id: created?.id ?? null, documentId: input.documentId };
    }),

  unlink: workspaceProcedure
    .meta({
      permission: 'document:update',
      ai: {
        expose: true,
        description: 'Remove a link between a document and something else.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        documentId: uuid,
        targetType: linkTarget,
        targetId: uuid,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .delete(documentLinks)
        .where(
          and(
            eq(documentLinks.workspaceId, ctx.workspace.id),
            eq(documentLinks.documentId, input.documentId),
            eq(documentLinks.targetType, input.targetType),
            eq(documentLinks.targetId, input.targetId),
          ),
        );

      ctx.emit({
        topic: topics.document(ctx.workspace.id, input.documentId),
        type: 'document.unlinked',
        payload: {
          documentId: input.documentId,
          targetType: input.targetType,
          targetId: input.targetId,
        },
      });

      return { documentId: input.documentId };
    }),

  /**
   * What links *to* something.
   *
   * The other half of "bidirectional": the row is written once from the document
   * side, and this is the read from the target's. `document_links_target_idx`
   * exists for exactly this query, which is why it is not optional.
   */
  backlinks: workspaceProcedure
    .meta({
      permission: 'document:read',
      ai: {
        expose: true,
        description:
          'List the documents that link to a work item or other entity. Use this to answer "what have we written about this" without searching.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        targetType: linkTarget,
        targetId: uuid,
        limit: z.number().int().min(1).max(100).default(50),
      }),
    )
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db
        .select({
          documentId: documentLinks.documentId,
          title: documents.title,
          icon: documents.icon,
          context: documentLinks.context,
          createdAt: documentLinks.createdAt,
        })
        .from(documentLinks)
        .innerJoin(documents, eq(documents.id, documentLinks.documentId))
        .where(
          and(
            eq(documentLinks.workspaceId, ctx.workspace.id),
            eq(documentLinks.targetType, input.targetType),
            eq(documentLinks.targetId, input.targetId),
            isNull(documents.deletedAt),
          ),
        )
        .orderBy(desc(documentLinks.createdAt))
        .limit(input.limit);

      return { backlinks: rows };
    }),
});

/* -------------------------------------------------------------------------- */
/*  Guards                                                                     */
/* -------------------------------------------------------------------------- */

type Ctx = Parameters<Parameters<typeof workspaceProcedure.query>[0]>[0]['ctx'];

async function assertDocumentExists(ctx: Ctx, id: string): Promise<void> {
  const [found] = await ctx.db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.id, id),
        eq(documents.workspaceId, ctx.workspace.id),
        isNull(documents.deletedAt),
      ),
    )
    .limit(1);
  if (!found) throw errors.notFound('document');
}

async function assertProjectExists(ctx: Ctx, id: string): Promise<void> {
  const [found] = await ctx.db
    .select({ id: projects.id })
    .from(projects)
    .where(
      and(
        eq(projects.id, id),
        eq(projects.workspaceId, ctx.workspace.id),
        isNull(projects.deletedAt),
      ),
    )
    .limit(1);
  if (!found) throw errors.notFound('project');
}

async function assertWorkItemExists(ctx: Ctx, id: string): Promise<void> {
  const [found] = await ctx.db
    .select({ id: workItems.id })
    .from(workItems)
    .where(
      and(
        eq(workItems.id, id),
        eq(workItems.workspaceId, ctx.workspace.id),
        isNull(workItems.deletedAt),
      ),
    )
    .limit(1);
  if (!found) throw errors.notFound('work item');
}

/**
 * Refuse a move that would put a document inside its own subtree.
 *
 * The check constraint stops a document being its own parent and nothing stops
 * a longer cycle. A cycle is not a corrupt row — every row is individually
 * valid — it is a sidebar that never finishes rendering and a walk that never
 * terminates, discovered by whoever opens the wiki next.
 */
async function assertNotADescendant(ctx: Ctx, id: string, parentId: string): Promise<void> {
  const rows = await ctx.db.execute<{ id: string }>(sql`
    with recursive ancestry as (
      select id, parent_id from documents
       where id = ${parentId} and workspace_id = ${ctx.workspace.id} and deleted_at is null
      union all
      select d.id, d.parent_id from documents d
        join ancestry a on d.id = a.parent_id
       where d.workspace_id = ${ctx.workspace.id} and d.deleted_at is null
    )
    select id from ancestry where id = ${id} limit 1
  `);

  if (rows.length > 0) {
    throw errors.conflict(
      'That would move the document inside one of its own pages. Choose a parent that is not below it.',
    );
  }
}
