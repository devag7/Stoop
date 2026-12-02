import { and, attachments, desc, eq, inArray, isNull, messages } from '@stoop/db';
import { topics } from '@stoop/realtime';
import { agentCan, can, errors } from '@stoop/shared';
import { z } from 'zod';

import type { WorkspaceContext } from '../context.js';
import { readVisibleChannel } from '../lib/channel-access.js';
import { router, workspaceProcedure } from '../trpc.js';

/**
 * Files, and the two-step that keeps them off this process.
 *
 * The bytes never pass through the procedure layer. `createUpload` decides
 * whether the caller may attach anything to this entity and hands back a
 * short-lived signed URL; the browser PUTs to storage directly; `confirm`
 * records the row. Streaming a 50MB video through tRPC would put it on the
 * same event loop as every board query, and the four-container budget has no
 * room for a second process to take it instead.
 *
 * The gap between the two steps is deliberate and is why `confirm` exists at
 * all: an upload that is started and abandoned leaves an object with no row,
 * which is a bucket to sweep rather than a broken message. The opposite order —
 * row first, bytes maybe — would leave a message pointing at a file that never
 * arrived.
 *
 * ## The key is not the file name
 *
 * Objects are keyed by workspace and a generated id. A key built from the
 * user's file name would let two people overwrite each other by both uploading
 * `screenshot.png`, and would put user-controlled text into a path.
 */

const uuid = z.string().uuid();

/**
 * What an attachment may hang off through this router. Checked before signing
 * anything. Document files are added through the document itself.
 */
const entity = z.enum(['message']);

type AttachableEntity = z.infer<typeof entity>;

/**
 * The stored kind, narrowed to the one this router knows how to authorise.
 *
 * The column's enum is wider — attachments can hang off documents too — and
 * `assertCanAttach` has a rule for messages only. A row of any other kind is
 * not this router's to serve, and saying "not found" is the honest answer
 * rather than inventing an access rule for it.
 */
function attachable(kind: string): AttachableEntity {
  if (kind !== 'message') throw errors.notFound('file');
  return kind;
}

export const attachmentRouter = router({
  createUpload: workspaceProcedure
    .meta({
      permission: 'channel:post',
      ai: {
        expose: false,
        description: 'Begin a file upload. Returns a short-lived URL the browser uploads to.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        entityType: entity,
        entityId: uuid,
        fileName: z.string().trim().min(1).max(255),
        mimeType: z.string().trim().min(1).max(255),
        sizeBytes: z
          .number()
          .int()
          .positive()
          .max(50 * 1024 * 1024, 'files are limited to 50MB'),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const storage = requireStorage(ctx);
      await assertCanAttach(ctx, input.entityType, input.entityId);

      // Workspace-prefixed so a bucket listing is already partitioned by tenant,
      // and random so nothing a user typed reaches the path.
      const key = `${ctx.workspace.id}/${crypto.randomUUID()}`;
      const url = await storage.presignPut(key, input.mimeType);

      return { key, url, bucket: storage.bucket };
    }),

  confirm: workspaceProcedure
    .meta({
      permission: 'channel:post',
      ai: {
        expose: false,
        description: 'Record a finished upload against its entity.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        entityType: entity,
        entityId: uuid,
        key: z.string().min(1).max(500),
        fileName: z.string().trim().min(1).max(255),
        mimeType: z.string().trim().min(1).max(255),
        sizeBytes: z.number().int().positive(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const storage = requireStorage(ctx);
      const target = await assertCanAttach(ctx, input.entityType, input.entityId);

      // The key is checked against this workspace rather than trusted. It came
      // back from a client, and a key from another tenant would otherwise
      // attach their file to this one's message.
      if (!input.key.startsWith(`${ctx.workspace.id}/`)) {
        throw errors.forbidden('attach a file from another workspace');
      }

      const [created] = await ctx.db
        .insert(attachments)
        .values({
          workspaceId: ctx.workspace.id,
          entityType: input.entityType,
          entityId: input.entityId,
          storageKey: input.key,
          storageBucket: storage.bucket,
          fileName: input.fileName,
          mimeType: input.mimeType,
          sizeBytes: input.sizeBytes,
          uploadedById: ctx.actor.userId,
        })
        .returning({
          id: attachments.id,
          fileName: attachments.fileName,
          mimeType: attachments.mimeType,
          sizeBytes: attachments.sizeBytes,
        });

      if (!created) throw errors.internal('attachment insert returned no row');

      // The message was sent before its files were uploaded, so the event that
      // announced it went out with none. Without this, everyone else looking
      // at the channel sees the text but not the file until they reload.
      if (target.channelId) {
        ctx.emit({
          topic: topics.channel(ctx.workspace.id, target.channelId),
          type: 'message.attached',
          payload: { id: input.entityId, threadId: target.threadId },
        });
      }

      return created;
    }),

  list: workspaceProcedure
    .meta({
      permission: 'channel:read',
      ai: { expose: false, description: 'Files on an entity.', mutation: false, risk: 'low' },
    })
    .input(z.object({ workspaceId: uuid.optional(), entityType: entity, entityId: uuid }))
    .query(async ({ ctx, input }) => {
      const storage = requireStorage(ctx);
      await assertCanAttach(ctx, input.entityType, input.entityId);

      const rows = await ctx.db
        .select({
          id: attachments.id,
          fileName: attachments.fileName,
          mimeType: attachments.mimeType,
          sizeBytes: attachments.sizeBytes,
          storageKey: attachments.storageKey,
          createdAt: attachments.createdAt,
          uploadedById: attachments.uploadedById,
        })
        .from(attachments)
        .where(
          and(
            eq(attachments.workspaceId, ctx.workspace.id),
            eq(attachments.entityType, input.entityType),
            eq(attachments.entityId, input.entityId),
            isNull(attachments.deletedAt),
          ),
        )
        .orderBy(desc(attachments.createdAt));

      // Signed per read, never stored. A URL saved on the row would be a public
      // link to a private file the moment it leaked, and it would expire in the
      // database while still looking valid.
      return {
        attachments: await Promise.all(
          rows.map(async (row) => ({
            id: row.id,
            fileName: row.fileName,
            mimeType: row.mimeType,
            sizeBytes: row.sizeBytes,
            createdAt: row.createdAt,
            uploadedById: row.uploadedById,
            url: await storage.presignGet(row.storageKey),
          })),
        ),
      };
    }),

  /**
   * Signed URLs for files already on screen.
   *
   * A timeline read returns file metadata and no URLs — see the note on
   * `attachmentsForMessages`. But a picture nobody can see is a file name, so
   * the client asks for the handful of ids a page is actually showing and gets
   * one signature each. Bounded at fifty, which is more files than fit on a
   * screen and few enough that a signature per id stays cheap.
   */
  /**
   * A picture that stands for somebody, or for a workspace.
   *
   * Separate from `createUpload` because an avatar hangs off no entity: there
   * is no message or task to check, and the two rules that matter are different
   * ones — it must be an image, and a workspace logo is an admin's to change
   * while a personal picture is not.
   *
   * The row stores the path this server serves (`/api/media/…`), never a signed
   * URL. A signed URL expires, and a column full of expired links is a column
   * of broken pictures a fortnight later.
   */
  imageUpload: workspaceProcedure
    .meta({
      permission: 'workspace:read',
      ai: {
        expose: false,
        description: 'Begin an avatar or workspace logo upload.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        kind: z.enum(['avatar', 'workspace_logo']),
        mimeType: z
          .string()
          .trim()
          .max(255)
          .refine((value) => value.startsWith('image/'), 'a picture must be an image'),
        sizeBytes: z
          .number()
          .int()
          .positive()
          .max(5 * 1024 * 1024, 'a picture is limited to 5MB'),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const storage = requireStorage(ctx);

      // Changing the workspace's logo is changing the workspace. Checked here
      // rather than at the choke point because the answer depends on which kind
      // of picture this is.
      if (input.kind === 'workspace_logo') {
        const mayUpdate =
          ctx.actor.kind === 'agent'
            ? agentCan(ctx.role, 'workspace:update')
            : can(ctx.role, 'workspace:update');
        if (!mayUpdate) throw errors.forbidden('change this workspace\u2019s logo');
      }

      const key =
        input.kind === 'avatar'
          ? `${ctx.workspace.id}/avatars/${ctx.actor.userId}/${crypto.randomUUID()}`
          : `${ctx.workspace.id}/logo/${crypto.randomUUID()}`;

      return {
        key,
        url: await storage.presignPut(key, input.mimeType),
        /** Put this in `users.image` or `workspaces.logoUrl`. */
        path: `/api/media/${key}`,
      };
    }),

  signed: workspaceProcedure
    .meta({
      permission: 'channel:read',
      ai: {
        expose: false,
        description: 'Signed URLs for known files.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), ids: z.array(uuid).min(1).max(50) }))
    .query(async ({ ctx, input }) => {
      const storage = requireStorage(ctx);

      const rows = await ctx.db
        .select({
          id: attachments.id,
          entityType: attachments.entityType,
          entityId: attachments.entityId,
          storageKey: attachments.storageKey,
        })
        .from(attachments)
        .where(
          and(
            eq(attachments.workspaceId, ctx.workspace.id),
            inArray(attachments.id, input.ids),
            isNull(attachments.deletedAt),
          ),
        );

      // Access is decided per owning entity, not per file, and each distinct
      // owner is checked once — fifty files on one message must not be fifty
      // channel lookups.
      const owners = new Map(rows.map((row) => [`${row.entityType}:${row.entityId}`, row]));
      for (const row of owners.values()) {
        await assertCanAttach(ctx, attachable(row.entityType), row.entityId);
      }

      return {
        urls: await Promise.all(
          rows.map(async (row) => ({ id: row.id, url: await storage.presignGet(row.storageKey) })),
        ),
      };
    }),

  rename: workspaceProcedure
    .meta({
      permission: 'channel:post',
      ai: {
        expose: false,
        description: 'Rename a file you uploaded.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        fileName: z.string().trim().min(1).max(255),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const file = await readAttachment(ctx, input.id);

      // Deliberately not a permission an admin can hold, for the same reason
      // editing someone else's message is not one: a renamed file still reads
      // as the thing they posted, and afterwards nothing on screen says who
      // changed the label.
      if (file.uploadedById !== ctx.actor.userId) {
        throw errors.forbidden('rename someone else\u2019s file');
      }

      const [updated] = await ctx.db
        .update(attachments)
        .set({ fileName: input.fileName })
        .where(eq(attachments.id, input.id))
        .returning({ id: attachments.id, fileName: attachments.fileName });

      if (!updated) throw errors.internal('attachment update returned no row');
      return updated;
    }),

  remove: workspaceProcedure
    .meta({
      permission: 'channel:post',
      ai: {
        expose: false,
        description: 'Remove a file from the thing it is attached to.',
        mutation: true,
        risk: 'destructive',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      const file = await readAttachment(ctx, input.id);

      // Removing someone else's file is moderation, and it is the same
      // moderation as removing their message — so it is the same permission,
      // split by actor kind the way the message router splits it.
      const mayRemoveAny =
        ctx.actor.kind === 'agent'
          ? agentCan(ctx.role, 'message:delete_any')
          : can(ctx.role, 'message:delete_any');

      if (file.uploadedById !== ctx.actor.userId && !mayRemoveAny) {
        throw errors.forbidden('remove someone else\u2019s file');
      }

      // Soft, like every other delete here. The object stays in the bucket for
      // a sweep to collect: a row that points at bytes which are already gone
      // is the one state this pair cannot recover from.
      await ctx.db
        .update(attachments)
        .set({ deletedAt: new Date() })
        .where(eq(attachments.id, input.id));

      return { id: input.id, deleted: true };
    }),
});

/**
 * One file, if the caller may see the thing it hangs off.
 *
 * The visibility question is delegated to the owning entity for the same
 * reason `assertCanAttach` delegates it: a file is exactly as private as the
 * message or task it is attached to, and a second opinion here is how the two
 * drift apart.
 */
async function readAttachment(ctx: WorkspaceContext, id: string) {
  const [file] = await ctx.db
    .select({
      id: attachments.id,
      entityType: attachments.entityType,
      entityId: attachments.entityId,
      fileName: attachments.fileName,
      uploadedById: attachments.uploadedById,
    })
    .from(attachments)
    .where(
      and(
        eq(attachments.workspaceId, ctx.workspace.id),
        eq(attachments.id, id),
        isNull(attachments.deletedAt),
      ),
    )
    .limit(1);

  if (!file) throw errors.notFound('file');
  await assertCanAttach(ctx, attachable(file.entityType), file.entityId);
  return file;
}

function requireStorage(ctx: WorkspaceContext) {
  if (!ctx.storage) {
    throw errors.internal('this deployment has no object storage configured');
  }
  return ctx.storage;
}

/**
 * Whether the caller may put a file on this thing.
 *
 * Delegated to the same rule the message itself uses: it is decided by the
 * channel that holds it. Inventing a separate
 * answer here is how a file becomes readable by someone who cannot read the
 * message it is attached to.
 */
async function assertCanAttach(
  ctx: WorkspaceContext,
  _entityType: AttachableEntity,
  entityId: string,
): Promise<{ channelId: string | null; threadId: string | null }> {
  const [message] = await ctx.db
    .select({ id: messages.id, channelId: messages.channelId, threadId: messages.threadId })
    .from(messages)
    .where(
      and(
        eq(messages.workspaceId, ctx.workspace.id),
        eq(messages.id, entityId),
        isNull(messages.deletedAt),
      ),
    )
    .limit(1);

  if (!message) throw errors.notFound('message');
  if (message.channelId) await readVisibleChannel(ctx, message.channelId);
  return { channelId: message.channelId, threadId: message.threadId };
}
