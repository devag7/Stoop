import {
  type SQL,
  type Transaction,
  and,
  asc,
  count,
  createGeneralChannel,
  eq,
  isNull,
  members,
  users,
  workspaces,
} from '@stoop/db';
import { topics } from '@stoop/realtime';
import { ROLES, errors } from '@stoop/shared';
import { z } from 'zod';
import { protectedProcedure, router, workspaceProcedure } from '../trpc.js';
import { workspaceExportProcedures } from './workspace-export.js';

/**
 * Workspaces and their membership — the tenancy root.
 *
 * Two things are worth calling out.
 *
 * First, tenancy. `workspaces` has no `workspace_id` column of its own; its
 * equivalent is `workspaces.id`, and membership is the access predicate. So
 * every read here joins `members` on the calling user rather than trusting an
 * id from the wire. `list` is the one procedure that deliberately reaches past
 * `ctx.workspace` — it answers "which workspaces am I in?", which cannot be
 * scoped to a single workspace by definition. It is still bounded by
 * `ctx.actor.userId`, which the caller cannot influence.
 *
 * Second, the last owner. A workspace with no owner cannot be recovered through
 * the product — nobody left can delete it, transfer it, or manage billing. Both
 * `updateMemberRole` and `removeMember` refuse that move with a typed conflict
 * rather than letting an admin strand the tenant. Who is an owner is for owners
 * to change, the same rule `invitation.create` follows.
 */

const uuid = z.string().uuid();
const role = z.enum(ROLES);
const slug = z
  .string()
  .trim()
  .min(2)
  .max(64)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, 'Use lowercase letters, numbers and hyphens.');

/** Fields safe to return for any workspace the caller belongs to. */
const workspaceColumns = {
  id: workspaces.id,
  organizationId: workspaces.organizationId,
  name: workspaces.name,
  slug: workspaces.slug,
  description: workspaces.description,
  logoUrl: workspaces.logoUrl,
  timezone: workspaces.timezone,
  createdAt: workspaces.createdAt,
} as const;

export const workspaceRouter = router({
  list: workspaceProcedure
    .meta({
      permission: 'workspace:read',
      ai: {
        expose: true,
        description:
          'List every workspace the current user belongs to, with their role in each. Use this to discover workspace ids before calling anything scoped to one; use workspace.byId when you already have the id.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional() }))
    .query(async ({ ctx }) => {
      const where: SQL[] = [
        eq(members.userId, ctx.actor.userId),
        isNull(members.deactivatedAt),
        isNull(workspaces.deletedAt),
      ];

      const rows = await ctx.db
        .select({ ...workspaceColumns, role: members.role, joinedAt: members.joinedAt })
        .from(members)
        .innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
        .where(and(...where))
        .orderBy(asc(workspaces.name), asc(workspaces.id));

      return { workspaces: rows };
    }),

  byId: workspaceProcedure
    .meta({
      permission: 'workspace:read',
      ai: {
        expose: true,
        description:
          'Fetch one workspace by id, including the caller’s role in it. Use workspace.bySlug when you only have the URL slug.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .query(async ({ ctx, input }) => {
      const where: SQL[] = [
        eq(workspaces.id, input.id),
        eq(members.userId, ctx.actor.userId),
        isNull(members.deactivatedAt),
        isNull(workspaces.deletedAt),
      ];

      const rows = await ctx.db
        .select({ ...workspaceColumns, role: members.role })
        .from(members)
        .innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
        .where(and(...where))
        .limit(1);

      const found = rows[0];
      if (!found) throw errors.notFound('workspace');
      return found;
    }),

  /**
   * Runs on `protectedProcedure`, not `workspaceProcedure`, and that is not an
   * oversight.
   *
   * `workspaceProcedure` resolves a workspace before the handler runs — from an
   * id in the input or one already on the session. This procedure exists
   * precisely for the case where neither is available: someone has opened
   * `/w/acme` and a slug is all we have. Scoping it would make it require the
   * answer it is being asked for.
   *
   * Tenancy is not weakened. The query joins `members` on `ctx.actor.userId`,
   * so a non-member gets NOT_FOUND for the same reason they would anywhere
   * else — a workspace they cannot reach is indistinguishable from one that
   * does not exist, which is what keeps slugs from being enumerable.
   */
  bySlug: protectedProcedure
    .meta({
      ai: {
        expose: true,
        description:
          'Fetch one workspace by its URL slug, including the caller’s role in it. Prefer workspace.byId when an id is available — slugs can be changed by an admin.',
        mutation: false,
        risk: 'low',
      },
      unscoped: {
        reason:
          'Runs before a workspace is resolved, so there is no role to check a permission against. Tenancy is enforced by the join on members.user_id in the query below, which is what makes a slug the caller cannot reach indistinguishable from one that does not exist.',
      },
    })
    .input(z.object({ slug }))
    .query(async ({ ctx, input }) => {
      const where: SQL[] = [
        eq(workspaces.slug, input.slug),
        eq(members.userId, ctx.actor.userId),
        isNull(members.deactivatedAt),
        isNull(workspaces.deletedAt),
      ];

      const rows = await ctx.db
        .select({ ...workspaceColumns, role: members.role })
        .from(members)
        .innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
        .where(and(...where))
        .limit(1);

      const found = rows[0];
      if (!found) throw errors.notFound('workspace');
      return found;
    }),

  create: workspaceProcedure
    .meta({
      permission: 'workspace:update',
      ai: {
        expose: true,
        description:
          'Create a new workspace alongside the current one, in the same organization, with the caller as its owner. This is a heavyweight container — for a new topic inside an existing workspace, create a channel instead.',
        mutation: true,
        risk: 'medium',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        name: z.string().trim().min(1).max(200),
        slug,
        description: z.string().max(2000).optional(),
        timezone: z.string().trim().max(64).default('UTC'),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.actor.userId;

      return ctx.db.transaction(async (tx) => {
        // The new workspace inherits the organization of the one the caller is
        // acting in. `ctx.workspace` carries only id and slug, so read it here.
        const currentRows = await tx
          .select({ organizationId: workspaces.organizationId })
          .from(workspaces)
          .where(and(eq(workspaces.id, ctx.workspace.id), isNull(workspaces.deletedAt)))
          .limit(1);

        const current = currentRows[0];
        if (!current) throw errors.notFound('workspace');

        // Slugs are globally unique. Check first so the caller gets a readable
        // message instead of a raw constraint violation.
        const clash = await tx
          .select({ id: workspaces.id })
          .from(workspaces)
          .where(eq(workspaces.slug, input.slug))
          .limit(1);

        if (clash[0]) {
          throw errors.conflict(
            `The workspace address "${input.slug}" is already taken. Pick a different one.`,
            { slug: input.slug },
          );
        }

        const inserted = await tx
          .insert(workspaces)
          .values({
            organizationId: current.organizationId,
            name: input.name,
            slug: input.slug,
            description: input.description,
            timezone: input.timezone,
            createdById: userId,
          })
          .returning({ id: workspaces.id, slug: workspaces.slug });

        const created = inserted[0];
        if (!created) throw errors.internal('workspace insert returned no row');

        // A workspace with no owner is unrecoverable, so the creator becomes one
        // in the same transaction that creates it.
        await tx.insert(members).values({
          workspaceId: created.id,
          userId,
          role: 'owner',
          invitedById: userId,
        });

        // And somewhere to speak: every workspace starts with #general.
        await createGeneralChannel(tx, { workspaceId: created.id, ownerId: userId });

        return { id: created.id, slug: created.slug };
      });
    }),

  update: workspaceProcedure
    .meta({
      permission: 'workspace:update',
      ai: {
        expose: true,
        description:
          'Update the current workspace’s name, description, logo or timezone. Does not touch membership — use workspace.updateMemberRole for that.',
        mutation: true,
        risk: 'medium',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        name: z.string().trim().min(1).max(200).optional(),
        description: z.string().max(2000).nullable().optional(),
        logoUrl: z.string().url().max(2048).nullable().optional(),
        timezone: z.string().trim().max(64).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const updated = await ctx.db
        .update(workspaces)
        .set({
          name: input.name,
          description: input.description,
          logoUrl: input.logoUrl,
          timezone: input.timezone,
          updatedAt: new Date(),
        })
        .where(and(eq(workspaces.id, ctx.workspace.id), isNull(workspaces.deletedAt)))
        .returning({ id: workspaces.id });

      if (!updated[0]) throw errors.notFound('workspace');
      return { id: updated[0].id };
    }),

  members: workspaceProcedure
    .meta({
      permission: 'workspace:read',
      ai: {
        expose: true,
        description:
          'List the people in this workspace with their role, title and user id. Use this to resolve a name mentioned by the user into the user id that mentions, direct messages and invitations need.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        includeDeactivated: z.boolean().default(false),
        roles: z.array(role).max(4).optional(),
        limit: z.number().int().min(1).max(500).default(200),
      }),
    )
    .query(async ({ ctx, input }) => {
      const where: SQL[] = [eq(members.workspaceId, ctx.workspace.id)];
      if (!input.includeDeactivated) where.push(isNull(members.deactivatedAt));
      if (input.roles?.length === 1 && input.roles[0]) {
        where.push(eq(members.role, input.roles[0]));
      }

      const rows = await ctx.db
        .select({
          userId: members.userId,
          role: members.role,
          jobTitle: members.jobTitle,
          statusEmoji: members.statusEmoji,
          statusText: members.statusText,
          statusExpiresAt: members.statusExpiresAt,
          dndUntil: members.dndUntil,
          joinedAt: members.joinedAt,
          deactivatedAt: members.deactivatedAt,
          name: users.name,
          displayName: users.displayName,
          email: users.email,
          image: users.image,
          isBot: users.isBot,
        })
        .from(members)
        .innerJoin(users, eq(users.id, members.userId))
        .where(and(...where))
        .orderBy(asc(users.name), asc(members.userId))
        .limit(input.limit);

      // Multi-role filtering is done here rather than with inArray so the common
      // single-role case stays a plain index lookup on (workspace_id, role).
      const selected = input.roles?.length
        ? rows.filter((m) => input.roles?.includes(m.role))
        : rows;

      // An expired status is not returned, rather than being swept by a job.
      // "In a meeting until 3" still showing at five is worse than no status at
      // all, and the way that happens is a cleanup job that stopped running.
      const now = Date.now();
      return {
        members: selected.map((member) =>
          member.statusExpiresAt && member.statusExpiresAt.getTime() <= now
            ? { ...member, statusEmoji: null, statusText: null, statusExpiresAt: null }
            : member,
        ),
      };
    }),

  setStatus: workspaceProcedure
    .meta({
      permission: 'workspace:read',
      ai: {
        expose: true,
        description:
          'Set the caller’s own status in this workspace — an emoji, a short line of text, and optionally a time it clears itself. Clearing is setting both to null. There is no way to set anybody else’s.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        emoji: z.string().trim().max(16).nullable().optional(),
        text: z.string().trim().max(120).nullable().optional(),
        /**
         * When it clears. Null means "until I change it".
         *
         * Capped at a week: a status set to expire in 2041 is a status nobody
         * will remember setting, which is the same as one that never expires
         * and reads as deliberate.
         */
        expiresAt: z.coerce.date().nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const week = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      if (input.expiresAt && input.expiresAt > week) {
        throw errors.invalid('A status can clear itself at most a week from now.');
      }
      if (input.expiresAt && input.expiresAt.getTime() <= Date.now()) {
        throw errors.invalid('That time has already passed.');
      }

      const set = {
        ...(input.emoji === undefined ? {} : { statusEmoji: input.emoji }),
        ...(input.text === undefined ? {} : { statusText: input.text }),
        ...(input.expiresAt === undefined ? {} : { statusExpiresAt: input.expiresAt }),
      };
      if (Object.keys(set).length === 0) throw errors.invalid('Name something to change.');

      const [updated] = await ctx.db
        .update(members)
        .set(set)
        // Always the caller's own row. No input names a user, so there is no
        // shape of call that writes a status onto a colleague.
        .where(and(eq(members.workspaceId, ctx.workspace.id), eq(members.userId, ctx.actor.userId)))
        .returning({
          statusEmoji: members.statusEmoji,
          statusText: members.statusText,
          statusExpiresAt: members.statusExpiresAt,
        });

      if (!updated) throw errors.notFound('member');
      return updated;
    }),

  setDoNotDisturb: workspaceProcedure
    .meta({
      permission: 'workspace:read',
      ai: {
        expose: true,
        description:
          'Pause the caller’s notifications until a time, or end the pause by passing null. Notifications are held rather than dropped — nothing is lost, only deferred.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), until: z.coerce.date().nullable() }))
    .mutation(async ({ ctx, input }) => {
      if (input.until && input.until.getTime() <= Date.now()) {
        throw errors.invalid('That time has already passed.');
      }

      const [updated] = await ctx.db
        .update(members)
        .set({ dndUntil: input.until })
        .where(and(eq(members.workspaceId, ctx.workspace.id), eq(members.userId, ctx.actor.userId)))
        .returning({ dndUntil: members.dndUntil });

      if (!updated) throw errors.notFound('member');
      return updated;
    }),

  updateMemberRole: workspaceProcedure
    .meta({
      permission: 'workspace:manage_members',
      ai: {
        expose: false,
        description:
          'Change a member’s workspace role. Administrative, and never available to the assistant.',
        mutation: true,
        risk: 'medium',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), userId: uuid, role }))
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      return ctx.db.transaction(async (tx) => {
        const found = await tx
          .select({ role: members.role })
          .from(members)
          .where(
            and(
              eq(members.workspaceId, workspaceId),
              eq(members.userId, input.userId),
              isNull(members.deactivatedAt),
            ),
          )
          .limit(1);

        const member = found[0];
        if (!member) throw errors.notFound('member');
        if (member.role === input.role) return { userId: input.userId, role: input.role };

        if ((member.role === 'owner' || input.role === 'owner') && ctx.role !== 'owner') {
          throw errors.forbidden('change who is an owner — only an owner can');
        }
        if (member.role === 'owner') await assertNotLastOwner(tx, workspaceId);

        const updated = await tx
          .update(members)
          .set({ role: input.role, updatedAt: new Date() })
          .where(and(eq(members.workspaceId, workspaceId), eq(members.userId, input.userId)))
          .returning({ userId: members.userId, role: members.role });

        const row = updated[0];
        if (!row) throw errors.notFound('member');
        return row;
      });
    }),

  removeMember: workspaceProcedure
    .meta({
      permission: 'workspace:manage_members',
      ai: {
        expose: false,
        description:
          'Remove someone from the workspace. Administrative, and never available to the assistant.',
        mutation: true,
        risk: 'destructive',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), userId: uuid }))
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      return ctx.db.transaction(async (tx) => {
        const found = await tx
          .select({ role: members.role })
          .from(members)
          .where(
            and(
              eq(members.workspaceId, workspaceId),
              eq(members.userId, input.userId),
              isNull(members.deactivatedAt),
            ),
          )
          .limit(1);

        const member = found[0];
        if (!member) throw errors.notFound('member');
        if (member.role === 'owner' && ctx.role !== 'owner') {
          throw errors.forbidden('remove an owner — only an owner can');
        }
        if (member.role === 'owner') await assertNotLastOwner(tx, workspaceId);

        // Deactivation, not deletion. The row is what attributes past work to a
        // person; access is revoked the moment `deactivated_at` is set (see the
        // membership lookup in trpc.ts).
        const updated = await tx
          .update(members)
          .set({ deactivatedAt: new Date(), updatedAt: new Date() })
          .where(and(eq(members.workspaceId, workspaceId), eq(members.userId, input.userId)))
          .returning({ userId: members.userId });

        const row = updated[0];
        if (!row) throw errors.notFound('member');

        // Cuts off the open connections of the person removed. Both socket
        // servers listen for this (the self-hosted gateway and the edge's
        // hub): they drop that person's subscriptions and huddle in this
        // workspace at once, rather than when the socket next reconnects.
        // Published after commit, like every event; it names only the person,
        // and only the servers subscribe to the topic.
        ctx.emit({
          topic: topics.membership(workspaceId),
          type: 'member.removed',
          payload: { userId: row.userId },
        });
        return { userId: row.userId, removed: true };
      });
    }),

  /** "Download a copy", in its own file: `exportData` and `exportMessages`. */
  ...workspaceExportProcedures,
});

/**
 * Refuse to demote or remove the workspace's only remaining owner.
 *
 * Called inside the same transaction that would perform the write, after the
 * target has been confirmed to be an owner.
 */
async function assertNotLastOwner(tx: Transaction, workspaceId: string): Promise<void> {
  const counted = await tx
    .select({ owners: count() })
    .from(members)
    .where(
      and(
        eq(members.workspaceId, workspaceId),
        eq(members.role, 'owner'),
        isNull(members.deactivatedAt),
      ),
    );

  if ((counted[0]?.owners ?? 0) <= 1) {
    throw errors.conflict(
      'This is the last owner of the workspace. Promote someone else to owner first — a workspace without an owner cannot be recovered.',
      { reason: 'last_owner' },
    );
  }
}
