import {
  and,
  channels,
  desc,
  documents,
  eq,
  isNull,
  messages,
  projects,
  sql,
  states,
  workItems,
} from '@sprintwire/db';
import { z } from 'zod';

import { visibleTo } from '../lib/channel-access.js';
import { router, workspaceProcedure } from '../trpc.js';

/**
 * One question asked of every surface at once.
 *
 * Search is where a unified graph either pays off or does not. Asking four
 * tables in one round trip and merging by rank is only possible because a chat
 * message, a work item, a document and a project are all in one database
 * scoped by one tenancy rule — a product whose chat is a separate service
 * answers this with four requests and no way to rank across them.
 *
 * ## Access is not uniform, and that is the whole difficulty
 *
 * Work items, documents and projects are visible to the workspace, so
 * row-level security is the entire answer. Messages are not: a private
 * channel sits inside the workspace boundary, so the message arm carries the
 * channel visibility predicate exactly as the message router does. A search
 * that forgot it would be the most effective way to read a private
 * conversation ever added to this codebase — type a word, get the line.
 *
 * ## Ranking
 *
 * `ts_rank_cd` per arm, then merged in JavaScript. Postgres could union and
 * rank in one statement, but the arms have different shapes and a UNION would
 * force every column into the widest one; merging four short lists costs
 * nothing at the limits this takes.
 */

const uuid = z.string().uuid();

export type SearchKind = 'work_item' | 'document' | 'project' | 'message' | 'channel';

export interface SearchHit {
  kind: SearchKind;
  id: string;
  title: string;
  /** A line of context. The message body, the document excerpt, the state. */
  detail: string | null;
  /** Where to go. Relative, so it survives the instance being renamed. */
  href: string;
  rank: number;
}

export const searchRouter = router({
  query: workspaceProcedure
    .meta({
      permission: 'workspace:read',
      ai: {
        expose: true,
        description:
          'Search across work items, documents, projects, channels and chat messages in one call, ranked together. Use this to resolve a vague reference — "the auth decision", "the importer bug" — into the thing the user means.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        q: z.string().trim().min(1).max(200),
        /** Narrow to one kind. Omitted, everything is searched. */
        kinds: z
          .array(z.enum(['work_item', 'document', 'project', 'message', 'channel']))
          .optional(),
        limit: z.number().int().min(1).max(50).default(20),
      }),
    )
    .query(async ({ ctx, input }) => {
      const wanted = new Set(
        input.kinds ?? ['work_item', 'document', 'project', 'message', 'channel'],
      );
      const slug = ctx.workspace.slug;
      const per = input.limit;

      // `websearch_to_tsquery` rather than `plainto_tsquery`: it understands
      // quoted phrases and `-exclusions`, which is what people already type
      // into every other search box they use.
      const query = sql`websearch_to_tsquery('sprintwire_english', ${input.q})`;
      const hits: SearchHit[] = [];

      if (wanted.has('work_item')) {
        const rows = await ctx.db
          .select({
            id: workItems.id,
            title: workItems.title,
            sequence: workItems.sequence,
            projectKey: projects.key,
            stateName: states.name,
            rank: sql<number>`ts_rank_cd(${workItems.searchTsv}, ${query})`,
          })
          .from(workItems)
          .innerJoin(projects, eq(projects.id, workItems.projectId))
          .leftJoin(states, eq(states.id, workItems.stateId))
          .where(
            and(
              eq(workItems.workspaceId, ctx.workspace.id),
              isNull(workItems.deletedAt),
              sql`${workItems.searchTsv} @@ ${query}`,
            ),
          )
          .orderBy(desc(sql`ts_rank_cd(${workItems.searchTsv}, ${query})`))
          .limit(per);

        for (const row of rows) {
          hits.push({
            kind: 'work_item',
            id: row.id,
            title: row.title,
            detail: [`${row.projectKey}-${row.sequence}`, row.stateName]
              .filter(Boolean)
              .join(' · '),
            href: `/w/${slug}/i/${row.id}`,
            rank: Number(row.rank),
          });
        }
      }

      if (wanted.has('document')) {
        const rows = await ctx.db
          .select({
            id: documents.id,
            title: documents.title,
            rank: sql<number>`ts_rank_cd(${documents.searchTsv}, ${query})`,
          })
          .from(documents)
          .where(
            and(
              eq(documents.workspaceId, ctx.workspace.id),
              isNull(documents.deletedAt),
              sql`${documents.searchTsv} @@ ${query}`,
            ),
          )
          .orderBy(desc(sql`ts_rank_cd(${documents.searchTsv}, ${query})`))
          .limit(per);

        for (const row of rows) {
          hits.push({
            kind: 'document',
            id: row.id,
            title: row.title,
            detail: null,
            href: `/w/${slug}/d/${row.id}`,
            rank: Number(row.rank),
          });
        }
      }

      if (wanted.has('project')) {
        const rows = await ctx.db
          .select({
            id: projects.id,
            name: projects.name,
            key: projects.key,
            rank: sql<number>`ts_rank_cd(${projects.searchTsv}, ${query})`,
          })
          .from(projects)
          .where(
            and(
              eq(projects.workspaceId, ctx.workspace.id),
              isNull(projects.deletedAt),
              sql`${projects.searchTsv} @@ ${query}`,
            ),
          )
          .orderBy(desc(sql`ts_rank_cd(${projects.searchTsv}, ${query})`))
          .limit(per);

        for (const row of rows) {
          hits.push({
            kind: 'project',
            id: row.id,
            title: row.name,
            detail: row.key,
            href: `/w/${slug}/p/${row.id}`,
            rank: Number(row.rank),
          });
        }
      }

      if (wanted.has('message')) {
        // The arm that needs more than the policy. Joined to `channels` so the
        // visibility predicate has a table to apply to — without the join there
        // is nothing to filter on, and every private message in the workspace
        // would be one search away.
        const rows = await ctx.db
          .select({
            id: messages.id,
            body: messages.body,
            channelId: messages.channelId,
            channelName: channels.name,
            rank: sql<number>`ts_rank_cd(${messages.searchTsv}, ${query})`,
          })
          .from(messages)
          .innerJoin(channels, eq(channels.id, messages.channelId))
          .where(
            and(
              eq(messages.workspaceId, ctx.workspace.id),
              isNull(messages.deletedAt),
              isNull(channels.deletedAt),
              visibleTo(ctx.actor.userId),
              sql`${messages.searchTsv} @@ ${query}`,
            ),
          )
          .orderBy(desc(sql`ts_rank_cd(${messages.searchTsv}, ${query})`))
          .limit(per);

        for (const row of rows) {
          hits.push({
            kind: 'message',
            id: row.id,
            title: row.body.slice(0, 140),
            detail: row.channelName ? `#${row.channelName}` : null,
            href: `/w/${slug}/c/${row.channelId}`,
            rank: Number(row.rank),
          });
        }
      }

      if (wanted.has('channel')) {
        // Channels have no tsv column, and adding one for a name would be a
        // GIN index over three words. Matched by name instead, under the same
        // visibility rule as everything else about a channel.
        const rows = await ctx.db
          .select({ id: channels.id, name: channels.name, topic: channels.topic })
          .from(channels)
          .where(
            and(
              eq(channels.workspaceId, ctx.workspace.id),
              isNull(channels.deletedAt),
              isNull(channels.archivedAt),
              visibleTo(ctx.actor.userId),
              sql`${channels.name} ilike ${`%${input.q}%`}`,
            ),
          )
          .limit(per);

        for (const row of rows) {
          hits.push({
            kind: 'channel',
            id: row.id,
            title: row.name ?? 'channel',
            detail: row.topic,
            // A name match is an exact-ish hit and should not be buried under a
            // long document that happens to mention the word twice.
            href: `/w/${slug}/c/${row.id}`,
            rank: 1,
          });
        }
      }

      hits.sort((a, b) => b.rank - a.rank);
      return { hits: hits.slice(0, input.limit) };
    }),
});
