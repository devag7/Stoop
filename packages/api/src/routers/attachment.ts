import { and, attachments, desc, eq, isNull, messages, workItems } from '@sprintwire/db';
import { errors } from '@sprintwire/shared';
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

/** What an attachment may hang off. Both are checked before signing anything. */
const entity = z.enum(['message', 'work_item']);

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
      await assertCanAttach(ctx, input.entityType, input.entityId);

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
            url: await storage.presignGet(row.storageKey),
          })),
        ),
      };
    }),
});

function requireStorage(ctx: WorkspaceContext) {
  if (!ctx.storage) {
    throw errors.internal('this deployment has no object storage configured');
  }
  return ctx.storage;
}

/**
 * Whether the caller may put a file on this thing.
 *
 * Delegated to the same rules the entity itself uses — a message is decided by
 * the channel that holds it, a work item by the workspace. Inventing a separate
 * answer here is how a file becomes readable by someone who cannot read the
 * message it is attached to.
 */
async function assertCanAttach(
  ctx: WorkspaceContext,
  entityType: 'message' | 'work_item',
  entityId: string,
): Promise<void> {
  if (entityType === 'work_item') {
    const [item] = await ctx.db
      .select({ id: workItems.id })
      .from(workItems)
      .where(
        and(
          eq(workItems.workspaceId, ctx.workspace.id),
          eq(workItems.id, entityId),
          isNull(workItems.deletedAt),
        ),
      )
      .limit(1);

    if (!item) throw errors.notFound('work item');
    return;
  }

  const [message] = await ctx.db
    .select({ id: messages.id, channelId: messages.channelId })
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
}
