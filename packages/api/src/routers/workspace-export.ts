import {
  and,
  asc,
  attachments,
  channels,
  documents,
  eq,
  isNull,
  members,
  messages,
  or,
  sql,
  threads,
  users,
  workspaces,
} from '@stoop/db';
import { errors } from '@stoop/shared';
import { z } from 'zod';
import { workspaceProcedure } from '../trpc.js';

/**
 * "Download a copy": the workspace's data as one JSON file, for an owner or
 * admin. Read-only.
 *
 * Split in two because of size: `exportData` returns everything but the
 * messages, and `exportMessages` pages through them newest first, so no single
 * response outgrows the host's body limit. The browser stitches the pages into
 * one file and stops at its cap (the newest 50,000).
 *
 * It follows the access rules already in force. Only public channels: a private
 * channel or a DM is readable only by its own members (`lib/channel-access.ts`),
 * and being an admin does not change that. Nothing soft-deleted, and no secrets
 * (tokens, keys, audit rows, storage keys, signed URLs).
 *
 * `workspace:manage_members` is held only by owners and admins, and by no agent
 * (`AGENT_DENIED`): an assistant should never be able to dump a workspace.
 */

/** Messages per `exportMessages` call. Keeps one response to a few megabytes. */
export const EXPORT_PAGE_SIZE = 2_500;

/** Attachments are metadata only, so this is generous; it is still a bound. */
const ATTACHMENT_CAP = 50_000;

export const EXPORT_NOTES = [
  'Private channels, direct messages and group DMs are not included: only their own members can read them, and being an owner or admin does not change that.',
  'Files are listed by name, size and type only. The files themselves are not in this download.',
  'Deleted messages, channels and documents are not included. Nor are API tokens, AI keys or other secrets.',
];

const uuid = z.string().uuid();

const exportMeta = {
  permission: 'workspace:manage_members',
  ai: {
    expose: false,
    description:
      'Export the workspace’s data for a download. Administrative, and never available to the assistant.',
    mutation: false,
    risk: 'low',
  },
} as const;

/**
 * The page key: a message's time truncated to milliseconds, the precision an
 * ISO string carries back as a cursor. Postgres keeps microseconds; comparing
 * those to a millisecond cursor would skip messages inside one millisecond.
 */
const messageTime = sql`date_trunc('milliseconds', ${messages.createdAt})`;

export const workspaceExportProcedures = {
  exportData: workspaceProcedure
    .meta(exportMeta)
    .input(z.object({ workspaceId: uuid.optional() }))
    .query(async ({ ctx }) => {
      const workspaceId = ctx.workspace.id;

      const [workspace] = await ctx.db
        .select({ name: workspaces.name, slug: workspaces.slug, createdAt: workspaces.createdAt })
        .from(workspaces)
        .where(and(eq(workspaces.id, workspaceId), isNull(workspaces.deletedAt)))
        .limit(1);
      if (!workspace) throw errors.notFound('workspace');

      // Email is already visible to every member through `workspace.members`.
      const people = await ctx.db
        .select({
          userId: members.userId,
          name: users.name,
          displayName: users.displayName,
          email: users.email,
          role: members.role,
          joinedAt: members.joinedAt,
          deactivatedAt: members.deactivatedAt,
        })
        .from(members)
        .innerJoin(users, eq(users.id, members.userId))
        .where(and(eq(members.workspaceId, workspaceId), isNull(users.deletedAt)))
        .orderBy(asc(users.name), asc(members.userId));

      const publicChannels = await ctx.db
        .select({
          id: channels.id,
          name: channels.name,
          topic: channels.topic,
          description: channels.description,
          archivedAt: channels.archivedAt,
          createdAt: channels.createdAt,
        })
        .from(channels)
        .where(
          and(
            eq(channels.workspaceId, workspaceId),
            eq(channels.type, 'public'),
            isNull(channels.deletedAt),
          ),
        )
        .orderBy(asc(channels.name));

      const docs = await ctx.db
        .select({
          id: documents.id,
          parentId: documents.parentId,
          title: documents.title,
          content: documents.plaintext,
          archivedAt: documents.archivedAt,
          updatedAt: documents.updatedAt,
        })
        .from(documents)
        .where(and(eq(documents.workspaceId, workspaceId), isNull(documents.deletedAt)))
        .orderBy(asc(documents.title));

      // Only files on something else in the export: a message in a public
      // channel or a live document. Never the storage key or a URL.
      const files = await ctx.db
        .select({
          id: attachments.id,
          attachedTo: attachments.entityType,
          attachedToId: attachments.entityId,
          fileName: attachments.fileName,
          mimeType: attachments.mimeType,
          sizeBytes: attachments.sizeBytes,
          createdAt: attachments.createdAt,
        })
        .from(attachments)
        .where(
          and(
            eq(attachments.workspaceId, workspaceId),
            isNull(attachments.deletedAt),
            or(
              and(
                eq(attachments.entityType, 'message'),
                sql`exists (
                  select 1 from ${messages}
                  inner join ${channels} on ${channels.id} = ${messages.channelId}
                  where ${messages.id} = ${attachments.entityId}
                    and ${messages.deletedAt} is null
                    and ${channels.type} = 'public'
                    and ${channels.deletedAt} is null
                )`,
              ),
              and(
                eq(attachments.entityType, 'document'),
                sql`exists (
                  select 1 from ${documents}
                  where ${documents.id} = ${attachments.entityId}
                    and ${documents.deletedAt} is null
                )`,
              ),
            ),
          ),
        )
        .orderBy(asc(attachments.createdAt))
        .limit(ATTACHMENT_CAP + 1);

      const notes = [...EXPORT_NOTES];
      if (files.length > ATTACHMENT_CAP) {
        notes.push(`Only the first ${ATTACHMENT_CAP.toLocaleString('en')} files are listed.`);
      }

      return {
        workspace,
        members: people.map(({ name, displayName, ...person }) => ({
          ...person,
          displayName: displayName ?? name,
        })),
        channels: publicChannels,
        documents: docs,
        attachments: files.slice(0, ATTACHMENT_CAP),
        notes,
      };
    }),

  exportMessages: workspaceProcedure
    .meta(exportMeta)
    .input(
      z.object({
        workspaceId: uuid.optional(),
        /** The last message of the previous page, as `nextCursor` gave it. */
        cursor: z.object({ at: z.string().datetime(), id: uuid }).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const where = [
        eq(messages.workspaceId, ctx.workspace.id),
        isNull(messages.deletedAt),
        eq(channels.type, 'public'),
        isNull(channels.deletedAt),
      ];
      // Compared and ordered on the same truncated key, so a page boundary
      // inside one millisecond neither skips nor repeats a message.
      if (input.cursor) {
        where.push(
          sql`(${messageTime}, ${messages.id}) < (${input.cursor.at}::timestamptz, ${input.cursor.id}::uuid)`,
        );
      }

      const rows = await ctx.db
        .select({
          id: messages.id,
          channelId: messages.channelId,
          threadParentId: threads.ownerMessageId,
          kind: messages.kind,
          authorId: messages.authorId,
          authorName: sql<string | null>`coalesce(${users.displayName}, ${users.name})`,
          text: messages.body,
          createdAt: messages.createdAt,
          editedAt: messages.editedAt,
          cursorAt: sql<string>`to_char(${messageTime} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
        })
        .from(messages)
        .innerJoin(channels, eq(channels.id, messages.channelId))
        .leftJoin(threads, eq(threads.id, messages.threadId))
        .leftJoin(users, eq(users.id, messages.authorId))
        .where(and(...where))
        .orderBy(sql`${messageTime} desc`, sql`${messages.id} desc`)
        .limit(EXPORT_PAGE_SIZE + 1);

      const page = rows.slice(0, EXPORT_PAGE_SIZE);
      const last = page.at(-1);
      return {
        messages: page.map(({ cursorAt: _cursor, ...message }) => message),
        nextCursor:
          rows.length > EXPORT_PAGE_SIZE && last ? { at: last.cursorAt, id: last.id } : null,
      };
    }),
};
