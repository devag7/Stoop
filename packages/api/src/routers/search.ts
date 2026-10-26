import type { SQL, SQLWrapper } from '@sprintwire/db';
import {
  and,
  channels,
  desc,
  documents,
  eq,
  gte,
  isNotNull,
  isNull,
  lt,
  messages,
  or,
  projects,
  sql,
  states,
  users,
  workItems,
} from '@sprintwire/db';
import { errors } from '@sprintwire/shared';
import { z } from 'zod';

import type { WorkspaceContext } from '../context.js';
import { visibleTo } from '../lib/channel-access.js';
import { EMBEDDING_DIMENSIONS } from '../lib/embeddings.js';
import { parseSearch } from '../lib/search-query.js';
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

/**
 * A vector as pgvector's text form, checked before it reaches a query.
 *
 * The width is asserted here because a wrong one is otherwise reported from
 * inside whichever arm runs first, naming a table rather than the argument the
 * caller got wrong — the same reason the choke point checks workspace ids are
 * uuids before Postgres has to.
 */
function toVectorLiteral(embedding: number[]): string {
  if (embedding.length !== EMBEDDING_DIMENSIONS) {
    throw errors.invalid(
      `That embedding has ${embedding.length} dimensions; this workspace indexes ${EMBEDDING_DIMENSIONS}.`,
    );
  }
  return `[${embedding.join(',')}]`;
}

export const searchRouter = router({
  query: workspaceProcedure
    .meta({
      permission: 'workspace:read',
      ai: {
        expose: true,
        description:
          'Search across work items, documents, projects, channels and chat messages in one call, ranked together. Modifiers narrow it to messages: from:@name, in:#channel, has:link, has:file, before:YYYY-MM-DD, after:YYYY-MM-DD (words may be omitted). Use this to resolve a vague reference — "the auth decision", "the importer bug" — into the thing the user means.',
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
      const parsed = parseSearch(input.q);
      const filtered = parsed.filters.length > 0;
      const asked = new Set(
        input.kinds ?? ['work_item', 'document', 'project', 'message', 'channel'],
      );
      // Modifiers describe messages — a work item has no channel to be `in:` — so
      // with one present this is a message search, and only that. Returning tasks
      // that ignore the filter would look like the filter had been ignored.
      const wanted = filtered ? new Set(asked.has('message') ? ['message' as const] : []) : asked;
      const slug = ctx.workspace.slug;
      const per = input.limit;

      // `websearch_to_tsquery` rather than `plainto_tsquery`: it understands
      // quoted phrases and `-exclusions`, which is what people already type
      // into every other search box they use. Over the words only: the
      // modifiers have been taken out, and `from:@ada` is not something to find.
      const query = sql`websearch_to_tsquery('sprintwire_english', ${parsed.text || input.q})`;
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
        const conditions: SQL[] = [
          eq(messages.workspaceId, ctx.workspace.id),
          isNull(messages.deletedAt),
          isNull(channels.deletedAt),
          visibleTo(ctx.actor.userId),
        ];
        // With words, match them; with only modifiers ("everything Ada wrote in
        // #eng last week") there is nothing to rank, so the newest come first.
        if (parsed.text) conditions.push(sql`${messages.searchTsv} @@ ${query}`);

        const names = (key: 'from' | 'in') =>
          parsed.filters.flatMap((filter) => (filter.key === key ? [filter.value] : []));
        const authors = names('from');
        if (authors.length > 0) {
          const any = or(...authors.map((name) => sql`${users.name} ilike ${`%${name}%`}`));
          if (any) conditions.push(any);
        }
        const rooms = names('in');
        if (rooms.length > 0) {
          const any = or(
            ...rooms.map(
              (name) =>
                sql`(${channels.name} ilike ${`%${name}%`} or ${channels.slug} = ${name.toLowerCase()})`,
            ),
          );
          if (any) conditions.push(any);
        }
        for (const filter of parsed.filters) {
          if (filter.key === 'has' && filter.value === 'link') {
            conditions.push(sql`${messages.body} ~* 'https?://'`);
          }
          if (filter.key === 'has' && filter.value === 'file') {
            conditions.push(
              sql`exists (select 1 from attachments a where a.entity_id = ${messages.id} and a.entity_type = 'message' and a.deleted_at is null)`,
            );
          }
        }
        // Typed operators, not a `sql` fragment: the driver binds a `Date` through the
        // column's own type and refuses one placed in raw SQL.
        if (parsed.before) conditions.push(lt(messages.createdAt, parsed.before));
        if (parsed.after) conditions.push(gte(messages.createdAt, parsed.after));

        const rows = await ctx.db
          .select({
            id: messages.id,
            body: messages.body,
            channelId: messages.channelId,
            channelName: channels.name,
            authorName: users.name,
            createdAt: messages.createdAt,
            rank: parsed.text
              ? sql<number>`ts_rank_cd(${messages.searchTsv}, ${query})`
              : sql<number>`0`,
          })
          .from(messages)
          .innerJoin(channels, eq(channels.id, messages.channelId))
          .leftJoin(users, eq(users.id, messages.authorId))
          .where(and(...conditions))
          .orderBy(
            parsed.text
              ? desc(sql`ts_rank_cd(${messages.searchTsv}, ${query})`)
              : desc(messages.createdAt),
          )
          .limit(per);

        for (const row of rows) {
          hits.push({
            kind: 'message',
            id: row.id,
            title: row.body.slice(0, 140),
            // Who and when matter once you are filtering by them; a plain search
            // keeps the shorter line it always had.
            detail: filtered
              ? [
                  row.authorName,
                  row.channelName ? `#${row.channelName}` : null,
                  row.createdAt.toISOString().slice(0, 10),
                ]
                  .filter(Boolean)
                  .join(' · ')
              : row.channelName
                ? `#${row.channelName}`
                : null,
            href: `/w/${slug}/c/${row.channelId}?m=${row.id}`,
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
      // The filters go back so the palette can show what was understood.
      return { hits: hits.slice(0, input.limit), filters: parsed.filters };
    }),
  /**
   * The same question, asked of meaning rather than of words.
   *
   * Extends `query` rather than replacing it (PROJECT.md §11). They answer
   * differently and both are worth having: keyword search finds "the auth
   * decision" when somebody wrote those words, and this finds it when they
   * wrote "how we're handling sign-in". The palette runs them side by side, so
   * a workspace with no embeddings loses nothing it had.
   *
   * The vector is supplied rather than computed here. Embedding the query is a
   * provider round trip, and doing it inside this procedure would put a
   * network call and a model's latency inside a read that the command palette
   * fires on every keystroke. The caller embeds once and searches as often as
   * it likes.
   *
   * ## Access, again
   *
   * Work items, documents and projects are visible to the workspace, so
   * row-level security is the whole answer. Messages are not, and the channel
   * visibility predicate is here for exactly the reason it is in `query`: a
   * semantic search that forgot it would be a *better* way to read a private
   * conversation than the keyword one, because it would not need the words.
   */
  semantic: workspaceProcedure
    .meta({
      permission: 'workspace:read',
      ai: {
        expose: true,
        description:
          'Search by meaning rather than by words, using an embedding of the question. Use search.query first — this finds things described differently from how they were written, and needs an embedding from ai.embed.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        /** From `ai.embed`. One vector, of the question. */
        embedding: z.array(z.number()).min(1),
        kinds: z.array(z.enum(['work_item', 'document', 'project', 'message'])).optional(),
        limit: z.number().int().min(1).max(50).default(20),
        /**
         * Cosine distance above which a row is not an answer.
         *
         * A vector search always returns its nearest neighbours, however far
         * away they are — so without a cutoff every question has twenty
         * confident answers, which is precisely the hallucination §7 exists to
         * prevent. 0.65 is loose enough to survive paraphrase and tight enough
         * that an unrelated workspace returns nothing.
         */
        maxDistance: z.number().min(0).max(2).default(0.65),
      }),
    )
    .query(({ ctx, input }) => semanticHits(ctx, input)),
});

/**
 * Distance as a score that sorts the same way `ts_rank_cd` does.
 *
 * `SearchHit.rank` is higher-is-better everywhere else, and the palette merges
 * these lists. Returning a distance here would put the worst semantic matches
 * at the top of a combined list, and nothing about that looks wrong.
 */
function similarityOf(distance: number): number {
  return 1 - Number(distance);
}

/**
 * Rows near an embedding, across every kind the caller can see.
 *
 * Shared by `search.semantic`, which is handed a vector, and
 * `ai.searchByMeaning`, which makes one from a question first — so the
 * visibility rules (private channels, deleted rows, this workspace only) live
 * in exactly one place.
 */
export async function semanticHits(
  ctx: WorkspaceContext,
  input: {
    embedding: number[];
    kinds?: ReadonlyArray<'work_item' | 'document' | 'project' | 'message'> | undefined;
    limit: number;
    maxDistance: number;
  },
): Promise<SearchHit[]> {
  const vector = toVectorLiteral(input.embedding);
  const wanted = new Set(input.kinds ?? ['work_item', 'document', 'project', 'message']);
  const slug = ctx.workspace.slug;
  const per = input.limit;
  const hits: SearchHit[] = [];

  /** `<=>` is pgvector's cosine distance: 0 identical, 2 opposite. */
  const distance = (column: SQL | SQLWrapper) => sql<number>`${column} <=> ${vector}::vector`;

  if (wanted.has('work_item')) {
    const rows = await ctx.db
      .select({
        id: workItems.id,
        title: workItems.title,
        sequence: workItems.sequence,
        projectKey: projects.key,
        stateName: states.name,
        distance: distance(workItems.embedding),
      })
      .from(workItems)
      .innerJoin(projects, eq(projects.id, workItems.projectId))
      .leftJoin(states, eq(states.id, workItems.stateId))
      .where(
        and(
          eq(workItems.workspaceId, ctx.workspace.id),
          isNull(workItems.deletedAt),
          isNotNull(workItems.embedding),
          sql`${workItems.embedding} <=> ${vector}::vector < ${input.maxDistance}`,
        ),
      )
      .orderBy(distance(workItems.embedding))
      .limit(per);

    for (const row of rows) {
      hits.push({
        kind: 'work_item',
        id: row.id,
        title: row.title,
        detail: [`${row.projectKey}-${row.sequence}`, row.stateName].filter(Boolean).join(' · '),
        href: `/w/${slug}/i/${row.id}`,
        rank: similarityOf(row.distance),
      });
    }
  }

  if (wanted.has('document')) {
    const rows = await ctx.db
      .select({
        id: documents.id,
        title: documents.title,
        distance: distance(documents.embedding),
      })
      .from(documents)
      .where(
        and(
          eq(documents.workspaceId, ctx.workspace.id),
          isNull(documents.deletedAt),
          isNotNull(documents.embedding),
          sql`${documents.embedding} <=> ${vector}::vector < ${input.maxDistance}`,
        ),
      )
      .orderBy(distance(documents.embedding))
      .limit(per);

    for (const row of rows) {
      hits.push({
        kind: 'document',
        id: row.id,
        title: row.title,
        detail: null,
        href: `/w/${slug}/d/${row.id}`,
        rank: similarityOf(row.distance),
      });
    }
  }

  if (wanted.has('project')) {
    const rows = await ctx.db
      .select({
        id: projects.id,
        name: projects.name,
        key: projects.key,
        distance: distance(projects.embedding),
      })
      .from(projects)
      .where(
        and(
          eq(projects.workspaceId, ctx.workspace.id),
          isNull(projects.deletedAt),
          isNotNull(projects.embedding),
          sql`${projects.embedding} <=> ${vector}::vector < ${input.maxDistance}`,
        ),
      )
      .orderBy(distance(projects.embedding))
      .limit(per);

    for (const row of rows) {
      hits.push({
        kind: 'project',
        id: row.id,
        title: row.name,
        detail: row.key,
        href: `/w/${slug}/p/${row.id}`,
        rank: similarityOf(row.distance),
      });
    }
  }

  if (wanted.has('message')) {
    // Joined to `channels` so the visibility predicate has a table to apply
    // to. Without the join there is nothing to filter on, and every private
    // message in the workspace is one *paraphrase* away.
    const rows = await ctx.db
      .select({
        id: messages.id,
        body: messages.body,
        channelId: messages.channelId,
        channelName: channels.name,
        distance: distance(messages.embedding),
      })
      .from(messages)
      .innerJoin(channels, eq(channels.id, messages.channelId))
      .where(
        and(
          eq(messages.workspaceId, ctx.workspace.id),
          isNull(messages.deletedAt),
          isNull(channels.deletedAt),
          visibleTo(ctx.actor.userId),
          isNotNull(messages.embedding),
          sql`${messages.embedding} <=> ${vector}::vector < ${input.maxDistance}`,
        ),
      )
      .orderBy(distance(messages.embedding))
      .limit(per);

    for (const row of rows) {
      hits.push({
        kind: 'message',
        id: row.id,
        title: row.body.slice(0, 140),
        detail: row.channelName ? `#${row.channelName}` : null,
        href: `/w/${slug}/c/${row.channelId}`,
        rank: similarityOf(row.distance),
      });
    }
  }

  return hits.sort((a, b) => b.rank - a.rank).slice(0, input.limit);
}
