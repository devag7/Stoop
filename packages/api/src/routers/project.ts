import { type SQL, and, asc, desc, eq, isNull, projects, sql, states } from '@sprintwire/db';
import { errors } from '@sprintwire/shared';
import { z } from 'zod';
import { append, rebalance } from '../lib/ordering.js';
import { router, workspaceProcedure } from '../trpc.js';

/**
 * Projects — the container every work item belongs to.
 *
 * `create` does two things that are easy to get wrong and expensive to fix
 * later, so both are done here, transactionally, rather than left to the caller:
 *
 *  1. It derives a unique project **key** (the `ENG` in `ENG-42`). Keys are
 *     unique per workspace and are baked into every identifier the project ever
 *     issues, so the deduplication below deliberately considers soft-deleted
 *     projects too — their rows still hold the unique index, and reusing a key
 *     would make old identifiers ambiguous.
 *
 *  2. It seeds a default workflow. A project with no states cannot accept a work
 *     item (`work_items.state_id` has to point somewhere for the board to render
 *     it), so shipping an empty project is shipping a broken one.
 */

const uuid = z.string().uuid();
const projectStatus = z.enum([
  'backlog',
  'planned',
  'in_progress',
  'paused',
  'completed',
  'cancelled',
]);
const visibility = z.enum(['workspace', 'private']);

/** Project keys are uppercase alphanumerics, 2–5 characters. */
const KEY_PATTERN = /^[A-Z0-9]{2,5}$/;
const projectKey = z.string().trim().toUpperCase().regex(KEY_PATTERN);

/**
 * The workflow a new project starts with.
 *
 * One state per `state_group`, which is the minimum that makes burndown,
 * "is it done?", and the board's column grouping all meaningful on day one.
 * `Todo` is the default because a freshly created item is committed-but-not-
 * started; putting new work straight into `Backlog` hides it from the board,
 * and putting it into `In Progress` lies about it.
 */
const DEFAULT_STATES = [
  { name: 'Backlog', group: 'backlog', color: '#6b7280' },
  { name: 'Todo', group: 'unstarted', color: '#3b82f6' },
  { name: 'In Progress', group: 'started', color: '#f59e0b' },
  { name: 'Done', group: 'completed', color: '#10b981' },
  { name: 'Cancelled', group: 'cancelled', color: '#ef4444' },
] as const;

const DEFAULT_STATE_NAME = 'Todo';

export const projectRouter = router({
  list: workspaceProcedure
    .meta({
      permission: 'project:read',
      ai: {
        expose: true,
        description:
          'List projects in this workspace. Use this to resolve a project name the user mentioned into the project id that work item, cycle, and module calls require.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        teamId: uuid.optional(),
        statuses: z.array(projectStatus).max(6).optional(),
        includeArchived: z.boolean().default(false),
        search: z.string().trim().max(200).optional(),
        orderBy: z.enum(['sortOrder', 'name', 'created', 'updated']).default('sortOrder'),
        limit: z.number().int().min(1).max(200).default(50),
      }),
    )
    .query(async ({ ctx, input }) => {
      const where: SQL[] = [eq(projects.workspaceId, ctx.workspace.id), isNull(projects.deletedAt)];

      if (input.teamId) where.push(eq(projects.teamId, input.teamId));
      if (!input.includeArchived) where.push(isNull(projects.archivedAt));
      if (input.statuses?.length === 1 && input.statuses[0]) {
        where.push(eq(projects.status, input.statuses[0]));
      }
      if (input.search) {
        where.push(
          sql`${projects.searchTsv} @@ websearch_to_tsquery('sprintwire_english', ${input.search})`,
        );
      }

      const orderBy: SQL =
        input.orderBy === 'name'
          ? asc(projects.name)
          : input.orderBy === 'created'
            ? desc(projects.createdAt)
            : input.orderBy === 'updated'
              ? desc(projects.updatedAt)
              : asc(projects.sortOrder);

      const rows = await ctx.db
        .select({
          id: projects.id,
          name: projects.name,
          key: projects.key,
          description: projects.description,
          icon: projects.icon,
          color: projects.color,
          status: projects.status,
          visibility: projects.visibility,
          teamId: projects.teamId,
          leadId: projects.leadId,
          startDate: projects.startDate,
          targetDate: projects.targetDate,
          sortOrder: projects.sortOrder,
          archivedAt: projects.archivedAt,
          updatedAt: projects.updatedAt,
        })
        .from(projects)
        .where(and(...where))
        .orderBy(orderBy, asc(projects.id))
        .limit(input.limit + 1);

      // Multi-status filtering happens here rather than with `inArray` so the
      // single-status case — the one the UI actually issues — stays a plain
      // index lookup on (workspace_id, status).
      const filtered = input.statuses?.length
        ? rows.filter((p) => input.statuses?.includes(p.status))
        : rows;

      const hasMore = filtered.length > input.limit;
      return {
        projects: hasMore ? filtered.slice(0, input.limit) : filtered,
        hasMore,
      };
    }),

  byId: workspaceProcedure
    .meta({
      permission: 'project:read',
      ai: {
        expose: true,
        description:
          'Fetch one project in full, together with its workflow states. Call this before creating or moving work items so you use real state ids rather than guessing at names.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db
        .select()
        .from(projects)
        .where(
          and(
            eq(projects.id, input.id),
            eq(projects.workspaceId, ctx.workspace.id),
            isNull(projects.deletedAt),
          ),
        )
        .limit(1);

      const project = rows[0];
      if (!project) throw errors.notFound('project');

      const workflow = await ctx.db
        .select({
          id: states.id,
          name: states.name,
          group: states.group,
          color: states.color,
          position: states.position,
          isDefault: states.isDefault,
        })
        .from(states)
        .where(and(eq(states.projectId, project.id), eq(states.workspaceId, ctx.workspace.id)))
        .orderBy(asc(states.position), asc(states.id));

      return { ...project, states: workflow };
    }),

  create: workspaceProcedure
    .meta({
      permission: 'project:create',
      ai: {
        expose: true,
        description:
          'Create a project and seed it with a default Backlog / Todo / In Progress / Done / Cancelled workflow. The short project key is generated from the name unless one is supplied.',
        mutation: true,
        risk: 'medium',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        name: z.string().trim().min(1).max(200),
        /** Supply to override the key derived from the name. */
        key: projectKey.optional(),
        description: z.string().max(10_000).optional(),
        icon: z.string().max(64).optional(),
        color: z.string().max(32).optional(),
        teamId: uuid.optional(),
        leadId: uuid.optional(),
        status: projectStatus.default('in_progress'),
        visibility: visibility.default('workspace'),
        startDate: z.string().date().optional(),
        targetDate: z.string().date().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;
      const userId = ctx.actor.userId;

      return ctx.db.transaction(async (tx) => {
        const base = input.key ?? deriveKey(input.name);

        // Soft-deleted projects are deliberately included: their rows still
        // occupy `projects_workspace_key_uq`, and recycling a key would make
        // every identifier they ever issued ambiguous.
        //
        // Every key in the workspace is fetched, not just those matching
        // `base%`. `uniqueKey` truncates the base to make room for a suffix —
        // PLATF becomes PLAT2, then PLA10 — so the candidates it generates do
        // not share a prefix with the base they came from. A prefix filter
        // therefore misses the very rows it is meant to detect, and the insert
        // hits the raw unique-constraint error this check exists to prevent.
        // Keys are five characters and there are tens per workspace; the filter
        // was never buying anything.
        const existing = await tx
          .select({ key: projects.key })
          .from(projects)
          .where(eq(projects.workspaceId, workspaceId));

        const taken = new Set(existing.map((p) => p.key));

        if (input.key && taken.has(input.key)) {
          throw errors.conflict(
            `The project key "${input.key}" is already used in this workspace. Choose another, or omit it and one will be generated.`,
            { key: input.key },
          );
        }

        const key = input.key ?? uniqueKey(base, taken);

        const lastRows = await tx
          .select({ sortOrder: projects.sortOrder })
          .from(projects)
          .where(and(eq(projects.workspaceId, workspaceId), isNull(projects.deletedAt)))
          .orderBy(desc(projects.sortOrder))
          .limit(1);

        const inserted = await tx
          .insert(projects)
          .values({
            workspaceId,
            name: input.name,
            key,
            description: input.description,
            icon: input.icon,
            color: input.color,
            teamId: input.teamId,
            leadId: input.leadId,
            status: input.status,
            visibility: input.visibility,
            startDate: input.startDate,
            targetDate: input.targetDate,
            sortOrder: append(lastRows[0]?.sortOrder ?? null),
            createdById: userId,
          })
          .returning({ id: projects.id, key: projects.key });

        const created = inserted[0];
        if (!created) throw errors.internal('project insert returned no row');

        // Evenly spaced positions, so the first few column reorders are pure
        // midpoint writes and never need a rebalance.
        const positions = rebalance(DEFAULT_STATES.length);

        const seeded = await tx
          .insert(states)
          .values(
            DEFAULT_STATES.map((state, i) => ({
              workspaceId,
              projectId: created.id,
              name: state.name,
              group: state.group,
              color: state.color,
              position: positions[i] ?? (i + 1) * 1024,
              isDefault: state.name === DEFAULT_STATE_NAME,
            })),
          )
          .returning({ id: states.id, name: states.name, isDefault: states.isDefault });

        return { id: created.id, key: created.key, states: seeded };
      });
    }),

  update: workspaceProcedure
    .meta({
      permission: 'project:update',
      ai: {
        expose: true,
        description:
          'Update a project’s name, description, status, lead or dates. The project key is immutable — it is embedded in every work item identifier the project has issued.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        name: z.string().trim().min(1).max(200).optional(),
        description: z.string().max(10_000).nullable().optional(),
        icon: z.string().max(64).nullable().optional(),
        color: z.string().max(32).nullable().optional(),
        status: projectStatus.optional(),
        visibility: visibility.optional(),
        teamId: uuid.nullable().optional(),
        leadId: uuid.nullable().optional(),
        defaultAssigneeId: uuid.nullable().optional(),
        startDate: z.string().date().nullable().optional(),
        targetDate: z.string().date().nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const updated = await ctx.db
        .update(projects)
        .set({
          // Stale once the text it was made from changes; the next index run
          // picks the project up again.
          ...(input.name !== undefined || input.description !== undefined
            ? { embedding: null }
            : {}),
          name: input.name,
          description: input.description,
          icon: input.icon,
          color: input.color,
          status: input.status,
          visibility: input.visibility,
          teamId: input.teamId,
          leadId: input.leadId,
          defaultAssigneeId: input.defaultAssigneeId,
          startDate: input.startDate,
          targetDate: input.targetDate,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(projects.id, input.id),
            eq(projects.workspaceId, ctx.workspace.id),
            isNull(projects.deletedAt),
          ),
        )
        .returning({ id: projects.id });

      if (!updated[0]) throw errors.notFound('project');
      return { id: updated[0].id };
    }),

  archive: workspaceProcedure
    .meta({
      permission: 'project:update',
      ai: {
        expose: true,
        description:
          'Archive a project, or restore one. Archived projects and their work items are retained and searchable but leave the active sidebar. Prefer this over delete.',
        mutation: true,
        risk: 'medium',
      },
    })
    .input(
      z.object({ workspaceId: uuid.optional(), id: uuid, archived: z.boolean().default(true) }),
    )
    .mutation(async ({ ctx, input }) => {
      const updated = await ctx.db
        .update(projects)
        .set({ archivedAt: input.archived ? new Date() : null, updatedAt: new Date() })
        .where(
          and(
            eq(projects.id, input.id),
            eq(projects.workspaceId, ctx.workspace.id),
            isNull(projects.deletedAt),
          ),
        )
        .returning({ id: projects.id });

      if (!updated[0]) throw errors.notFound('project');
      return { id: updated[0].id, archived: input.archived };
    }),

  delete: workspaceProcedure
    .meta({
      permission: 'project:delete',
      ai: {
        expose: false,
        description:
          'Delete a project and everything filed under it. Irreversible from the user’s point of view, and never available to the assistant — archive instead.',
        mutation: true,
        risk: 'destructive',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      // Soft delete. The row survives so the key stays reserved and historic
      // identifiers keep resolving; a retention job does the hard delete.
      const deleted = await ctx.db
        .update(projects)
        .set({ deletedAt: new Date(), updatedAt: new Date() })
        .where(
          and(
            eq(projects.id, input.id),
            eq(projects.workspaceId, ctx.workspace.id),
            isNull(projects.deletedAt),
          ),
        )
        .returning({ id: projects.id });

      if (!deleted[0]) throw errors.notFound('project');
      return { id: deleted[0].id };
    }),
});

/* -------------------------------------------------------------------------- */
/*  Key generation                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Derive a candidate project key from a name.
 *
 * Multi-word names become initials (`Design System` -> `DS`); single words are
 * truncated (`Platform` -> `PLATF`). The result is always 2–5 uppercase
 * alphanumerics, because that is what `KEY_PATTERN` and every identifier the
 * project issues depend on.
 */
export function deriveKey(name: string): string {
  const words = name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);

  if (words.length === 0) return 'PROJ';

  const initials = words
    .map((word) => word.charAt(0))
    .join('')
    .slice(0, 5);

  const first = words[0] ?? '';
  // Initials only pay off once there is more than one word to abbreviate, and
  // a single leading initial ("Platform" -> "P") is too short to be a key.
  const base = initials.length >= 2 ? initials : first.slice(0, 5);

  return base.length >= 2 ? base : `${base}${first.slice(1)}XX`.slice(0, 3);
}

/**
 * First key not already used in the workspace, starting from `base`.
 *
 * Collisions get a numeric suffix, truncating the base as needed to stay inside
 * the five-character budget: `ENG`, `ENG2`, `ENG3`, … `ENG99`, `EN100`.
 */
export function uniqueKey(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;

  for (let n = 2; n < 1000; n++) {
    const suffix = String(n);
    const candidate = `${base.slice(0, Math.max(1, 5 - suffix.length))}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }

  throw errors.conflict(
    `Could not derive a free project key from "${base}". Supply one explicitly.`,
    { base },
  );
}
