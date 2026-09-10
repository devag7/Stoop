import { and, asc, count, eq, inArray, isNull, teamMembers, teams, users } from '@sprintwire/db';
import { errors } from '@sprintwire/shared';
import { z } from 'zod';

import { router, workspaceProcedure } from '../trpc.js';

/**
 * Teams — a name for a group of people, and who is in it.
 *
 * Tier A parity. `teams` and `team_members` have been in the schema since
 * migration 0001 with nothing able to write a row, so a project's `team_id`
 * could only ever be null.
 *
 * A team here is an *organisational* grouping, not an access one. It does not
 * grant or withhold anything — permissions come from the workspace role and,
 * for a channel, from membership. That is worth stating because "team" in most
 * products means both, and somebody will reasonably expect adding a person to
 * a team to give them something.
 */

const uuid = z.string().uuid();

const TEAM_COLUMNS = {
  id: teams.id,
  name: teams.name,
  description: teams.description,
  color: teams.color,
  leadId: teams.leadId,
  createdAt: teams.createdAt,
} as const;

export const teamRouter = router({
  list: workspaceProcedure
    .meta({
      permission: 'workspace:read',
      ai: {
        expose: true,
        description:
          'List the workspace’s teams with how many people are in each. A team is an organisational grouping — it does not grant access to anything.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional() }))
    .query(async ({ ctx }) => {
      const rows = await ctx.db
        .select(TEAM_COLUMNS)
        .from(teams)
        .where(and(eq(teams.workspaceId, ctx.workspace.id), isNull(teams.deletedAt)))
        .orderBy(asc(teams.name));

      if (rows.length === 0) return { teams: [] };

      // One grouped query rather than one per team: a workspace with twenty
      // teams should not cost twenty round trips to render a settings page.
      const counts = await ctx.db
        .select({ teamId: teamMembers.teamId, members: count() })
        .from(teamMembers)
        .where(
          and(
            eq(teamMembers.workspaceId, ctx.workspace.id),
            inArray(
              teamMembers.teamId,
              rows.map((team) => team.id),
            ),
          ),
        )
        .groupBy(teamMembers.teamId);

      const byTeam = new Map(counts.map((row) => [row.teamId, Number(row.members)]));
      return { teams: rows.map((team) => ({ ...team, memberCount: byTeam.get(team.id) ?? 0 })) };
    }),

  members: workspaceProcedure
    .meta({
      permission: 'workspace:read',
      ai: {
        expose: true,
        description:
          'List the people in one team, with their names. Use this to resolve "the platform team" into the user ids that assignment and mention calls need.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), teamId: uuid }))
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db
        .select({
          userId: teamMembers.userId,
          name: users.name,
          email: users.email,
          image: users.image,
        })
        .from(teamMembers)
        .innerJoin(users, eq(users.id, teamMembers.userId))
        .where(
          and(eq(teamMembers.workspaceId, ctx.workspace.id), eq(teamMembers.teamId, input.teamId)),
        )
        .orderBy(asc(users.name));

      return { members: rows };
    }),

  create: workspaceProcedure
    .meta({
      permission: 'team:manage',
      ai: {
        expose: true,
        description:
          'Create a team. Organisational only — it groups people and can lead a project, and grants no access by itself.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        name: z.string().trim().min(1).max(120),
        description: z.string().trim().max(1000).optional(),
        color: z.string().trim().max(32).optional(),
        leadId: uuid.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const [created] = await ctx.db
        .insert(teams)
        .values({
          workspaceId: ctx.workspace.id,
          name: input.name,
          ...(input.description ? { description: input.description } : {}),
          ...(input.color ? { color: input.color } : {}),
          ...(input.leadId ? { leadId: input.leadId } : {}),
        })
        .returning(TEAM_COLUMNS);

      if (!created) throw errors.internal('the team insert returned no row');
      return created;
    }),

  update: workspaceProcedure
    .meta({ permission: 'team:manage' })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        name: z.string().trim().min(1).max(120).optional(),
        description: z.string().trim().max(1000).nullable().optional(),
        color: z.string().trim().max(32).nullable().optional(),
        leadId: uuid.nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { id, workspaceId: _scope, ...changes } = input;
      const set = Object.fromEntries(
        Object.entries(changes).filter(([, value]) => value !== undefined),
      );
      if (Object.keys(set).length === 0) throw errors.invalid('Name something to change.');

      const [updated] = await ctx.db
        .update(teams)
        .set(set)
        .where(
          and(eq(teams.id, id), eq(teams.workspaceId, ctx.workspace.id), isNull(teams.deletedAt)),
        )
        .returning(TEAM_COLUMNS);

      if (!updated) throw errors.notFound('team');
      return updated;
    }),

  addMember: workspaceProcedure
    .meta({
      permission: 'team:manage',
      ai: {
        expose: true,
        description:
          'Add a workspace member to a team. Grants no access — a team is a grouping. Adding somebody who is already in it is not an error.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), teamId: uuid, userId: uuid }))
    .mutation(async ({ ctx, input }) => {
      // The team has to be this workspace's. Tenancy is never inferred from an
      // id, and this call carries two.
      const [team] = await ctx.db
        .select({ id: teams.id })
        .from(teams)
        .where(
          and(
            eq(teams.id, input.teamId),
            eq(teams.workspaceId, ctx.workspace.id),
            isNull(teams.deletedAt),
          ),
        )
        .limit(1);

      if (!team) throw errors.notFound('team');

      await ctx.db
        .insert(teamMembers)
        .values({
          workspaceId: ctx.workspace.id,
          teamId: input.teamId,
          userId: input.userId,
        })
        // Already a member is the state the caller asked for.
        .onConflictDoNothing();

      return { ok: true };
    }),

  removeMember: workspaceProcedure
    .meta({ permission: 'team:manage' })
    .input(z.object({ workspaceId: uuid.optional(), teamId: uuid, userId: uuid }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .delete(teamMembers)
        .where(
          and(
            eq(teamMembers.workspaceId, ctx.workspace.id),
            eq(teamMembers.teamId, input.teamId),
            eq(teamMembers.userId, input.userId),
          ),
        );

      // Deliberately not an error when there was nothing to remove: the caller
      // asked for "not in this team", and that is now true either way.
      return { ok: true };
    }),

  remove: workspaceProcedure
    .meta({ permission: 'team:manage' })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      const [removed] = await ctx.db
        .update(teams)
        .set({ deletedAt: new Date() })
        .where(
          and(
            eq(teams.id, input.id),
            eq(teams.workspaceId, ctx.workspace.id),
            isNull(teams.deletedAt),
          ),
        )
        .returning({ id: teams.id });

      if (!removed) throw errors.notFound('team');
      return removed;
    }),
});
