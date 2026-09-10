import {
  type SQL,
  and,
  asc,
  channelMembers,
  channels,
  desc,
  eq,
  inArray,
  isNull,
  members,
  threads,
  users,
} from '@sprintwire/db';
import { topics } from '@sprintwire/realtime';
import { errors } from '@sprintwire/shared';
import { z } from 'zod';
import type { WorkspaceContext } from '../context.js';
import { recordActivity } from '../lib/activity.js';
import {
  channelColumns,
  hasUnread,
  memberOf,
  membershipColumns,
  myMembership,
  readVisibleChannel,
  visibleTo,
} from '../lib/channel-access.js';
import { router, workspaceProcedure } from '../trpc.js';

/**
 * Channels, and who may see them.
 *
 * ## Row-level security cannot answer this one
 *
 * Every other router leans on the policy: scope to the workspace and the rows
 * you can reach are the rows you may read. A private channel breaks that,
 * because it sits *inside* the workspace boundary. The policy scopes to the
 * tenant and a tenant is a team, so it will happily return a private channel to
 * any member of the workspace.
 *
 * The visibility rule is therefore a predicate in every query — `visibleTo`
 * below — in exactly the way `inbox.ts` carries `user_id`. There is no read
 * here that does not carry it.
 *
 * ## Non-members get NOT_FOUND
 *
 * Not FORBIDDEN. FORBIDDEN confirms the channel exists, which turns any id into
 * an oracle: a caller could enumerate ids and learn which private conversations
 * a workspace holds, and their names, without ever being in one. The two cases
 * are deliberately indistinguishable from outside.
 *
 * ## A channel's timeline is a thread
 *
 * Creating a channel creates the thread that is its main timeline, in the same
 * transaction. A channel without one is a conversation with nowhere to speak,
 * and `threads_owner_channel_uq` means there can never be a second.
 */

const uuid = z.string().uuid();

export const channelRouter = router({
  list: workspaceProcedure
    .meta({
      permission: 'channel:read',
      ai: {
        expose: true,
        description:
          'List channels the caller can see — every public channel in the workspace, plus the private channels, DMs and group DMs they are a member of. Use this to resolve a channel name like "#eng" into the id that message calls require.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        /** Only channels the caller has actually joined. */
        joinedOnly: z.boolean().default(false),
        includeArchived: z.boolean().default(false),
        limit: z.number().int().min(1).max(200).default(100),
      }),
    )
    .query(async ({ ctx, input }) => {
      const where: SQL[] = [
        eq(channels.workspaceId, ctx.workspace.id),
        isNull(channels.deletedAt),
        visibleTo(ctx.actor.userId),
      ];

      if (!input.includeArchived) where.push(isNull(channels.archivedAt));
      if (input.joinedOnly) {
        where.push(memberOf(ctx.actor.userId));
      }

      const rows = await ctx.db
        .select({ ...channelColumns, ...membershipColumns })
        .from(channels)
        // The caller's own row, or nulls. A sidebar has to say which channels
        // have something new in them, and answering that per channel with a
        // second round trip is what makes a sidebar slow.
        .leftJoin(channelMembers, myMembership(ctx.actor.userId))
        .where(and(...where))
        .orderBy(desc(channels.lastMessageAt), asc(channels.name), asc(channels.id))
        .limit(input.limit);

      const withUnread = rows.map((row) => ({
        ...row,
        hasUnread: hasUnread(row),
        unreadMentions: row.unreadMentions ?? 0,
        isJoined: row.memberRole !== null,
      }));

      return { channels: await withParticipants(ctx, withUnread) };
    }),

  byId: workspaceProcedure
    .meta({
      permission: 'channel:read',
      ai: {
        expose: true,
        description:
          'Read one channel by id, including whether the caller is a member of it. Returns NOT_FOUND for a channel the caller cannot see, which is the same answer a channel that does not exist gives.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .query(async ({ ctx, input }) => {
      const channel = await readVisibleChannel(ctx, input.id);

      const [membership] = await ctx.db
        .select({
          role: channelMembers.role,
          lastReadAt: channelMembers.lastReadAt,
          // The header renders the caller's own preferences, so they have to
          // arrive with the channel rather than in a second round trip that
          // makes the star and the bell pop in a frame late.
          isMuted: channelMembers.isMuted,
          isStarred: channelMembers.isStarred,
          notificationLevel: channelMembers.notificationLevel,
        })
        .from(channelMembers)
        .where(
          and(
            eq(channelMembers.channelId, input.id),
            eq(channelMembers.userId, ctx.actor.userId),
            isNull(channelMembers.leftAt),
          ),
        )
        .limit(1);

      const [withNames] = await withParticipants(ctx, [channel]);
      // `withParticipants` returns one row per row it was given, so this is
      // never undefined; asserting it keeps `participants` on the return type
      // rather than making it optional for every caller.
      if (!withNames) throw errors.internal('participant lookup lost a channel');
      return { ...withNames, membership: membership ?? null };
    }),

  create: workspaceProcedure
    .meta({
      permission: 'channel:create',
      ai: {
        expose: true,
        description:
          'Create a channel and its main timeline. The creator joins it as owner. Use type "private" for a channel only invited people can see.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        name: z.string().trim().min(1).max(80),
        type: z.enum(['public', 'private']).default('public'),
        topic: z.string().trim().max(280).optional(),
        description: z.string().trim().max(2000).optional(),
        projectId: uuid.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const slug = slugify(input.name);
      if (!slug) throw errors.conflict('That channel name has no usable characters.');

      const [clash] = await ctx.db
        .select({ id: channels.id })
        .from(channels)
        .where(
          and(
            eq(channels.workspaceId, ctx.workspace.id),
            eq(channels.slug, slug),
            isNull(channels.deletedAt),
          ),
        )
        .limit(1);

      if (clash) throw errors.conflict(`A channel called #${slug} already exists.`);

      const [created] = await ctx.db
        .insert(channels)
        .values({
          workspaceId: ctx.workspace.id,
          type: input.type,
          name: input.name,
          slug,
          ...(input.topic ? { topic: input.topic } : {}),
          ...(input.description ? { description: input.description } : {}),
          ...(input.projectId ? { projectId: input.projectId } : {}),
          createdById: ctx.actor.userId,
        })
        .returning(channelColumns);

      if (!created) throw errors.internal('channel insert returned no row');

      // The main timeline. Created here rather than lazily on first message so
      // a channel is never briefly a thing you cannot speak in, and so the
      // uniqueness index is what guarantees there is exactly one.
      await ctx.db.insert(threads).values({
        workspaceId: ctx.workspace.id,
        ownerType: 'channel',
        ownerChannelId: created.id,
        createdById: ctx.actor.userId,
      });

      await ctx.db.insert(channelMembers).values({
        workspaceId: ctx.workspace.id,
        channelId: created.id,
        userId: ctx.actor.userId,
        role: 'owner',
      });

      await recordActivity(ctx, {
        entityType: 'channel',
        entityId: created.id,
        action: 'created',
        newValue: created.name,
      });

      // Announced on the workspace topic, not the channel's own: nobody is
      // watching a channel that did not exist a moment ago. A private channel
      // is deliberately not announced at all — the name alone would leak it to
      // people who cannot see the channel.
      if (created.type === 'public') {
        ctx.emit({
          topic: topics.workspace(ctx.workspace.id),
          type: 'channel.created',
          payload: { id: created.id, name: created.name, slug: created.slug },
        });
      }

      return created;
    }),

  /**
   * A direct conversation with one person or a few.
   *
   * Not a separate table, and not a separate router. A DM is a channel whose
   * type says nobody may browse into it and whose name is derived from who is
   * in it — `channels_named_unless_dm_ck` is the constraint that makes the
   * missing name legal rather than a bug waiting to be noticed.
   *
   * Opening the same conversation twice returns the same channel. Two people
   * cannot each hold their own copy of a thread they are both in, and without
   * this every reopen would create another empty one.
   */
  openDirect: workspaceProcedure
    .meta({
      permission: 'channel:create',
      ai: {
        expose: true,
        description:
          'Open a direct message with one person, or a group DM with several. Returns the existing conversation if there already is one rather than starting a second.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        /** Everyone except the caller, who is always in it. */
        userIds: z.array(uuid).min(1).max(15),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const participants = [...new Set([...input.userIds, ctx.actor.userId])].sort();
      if (participants.length < 2) {
        throw errors.conflict('A direct message needs someone else in it.');
      }

      // Everyone in it must be in the workspace. Without this a DM is a way to
      // pull an id from another tenant into a conversation and read the
      // membership list back out of it.
      const inWorkspace = await ctx.db
        .select({ userId: members.userId })
        .from(members)
        .where(
          and(
            eq(members.workspaceId, ctx.workspace.id),
            inArray(members.userId, participants),
            isNull(members.deactivatedAt),
          ),
        );

      if (inWorkspace.length !== participants.length) {
        throw errors.notFound('member');
      }

      const type = participants.length === 2 ? 'dm' : 'group_dm';

      // The identity of a DM is its exact set of participants, so that set is
      // what is matched on — sorted and joined into the slug, which makes the
      // existing unique index on (workspace, slug) do the work a
      // "find a channel with exactly these members" query would otherwise need
      // a group-by and a count to express.
      const slug = `dm:${participants.join(':')}`;

      const [existing] = await ctx.db
        .select(channelColumns)
        .from(channels)
        .where(
          and(
            eq(channels.workspaceId, ctx.workspace.id),
            eq(channels.slug, slug),
            isNull(channels.deletedAt),
          ),
        )
        .limit(1);

      if (existing) return { ...existing, created: false };

      const [created] = await ctx.db
        .insert(channels)
        .values({
          workspaceId: ctx.workspace.id,
          type,
          slug,
          createdById: ctx.actor.userId,
        })
        .returning(channelColumns);

      if (!created) throw errors.internal('channel insert returned no row');

      await ctx.db.insert(threads).values({
        workspaceId: ctx.workspace.id,
        ownerType: 'channel',
        ownerChannelId: created.id,
        createdById: ctx.actor.userId,
      });

      await ctx.db.insert(channelMembers).values(
        participants.map((userId) => ({
          workspaceId: ctx.workspace.id,
          channelId: created.id,
          userId,
          role: 'member' as const,
        })),
      );

      // Announced to each participant's own stream rather than to the
      // workspace: a DM's existence is not the workspace's business, and the
      // people who need to know are exactly the people in it.
      for (const userId of participants) {
        ctx.emit({
          topic: topics.user(ctx.workspace.id, userId),
          type: 'channel.opened',
          payload: { id: created.id, type },
        });
      }

      return { ...created, created: true };
    }),

  /**
   * Rename a channel, or change what it says it is for.
   *
   * There was no way to do this at all: name, topic and description were set
   * once at creation and then fixed for the life of the channel. A team that
   * renames a project renames its channel on the same afternoon, and the
   * absence showed up as people making a second channel and abandoning the
   * first.
   *
   * The slug deliberately does not move with the name. Links to a channel are
   * shared in other channels, in work items and outside the product, and a
   * rename that breaks them trades a small tidiness for a class of dead link.
   */
  update: workspaceProcedure
    .meta({
      permission: 'channel:manage',
      ai: {
        expose: true,
        description:
          'Rename a channel or change its topic or description. Use this to keep a channel’s purpose accurate; it does not move the slug, so existing links keep working.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        name: z.string().trim().min(1).max(80).optional(),
        topic: z.string().trim().max(250).nullable().optional(),
        description: z.string().trim().max(1000).nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // Through the visibility rule first, always: taking the id straight into
      // an UPDATE would let a member of the workspace rename a private channel
      // they cannot see.
      const before = await readVisibleChannel(ctx, input.id);

      const changes: Record<string, unknown> = {};
      if (input.name !== undefined) changes.name = input.name;
      if (input.topic !== undefined) changes.topic = input.topic;
      if (input.description !== undefined) changes.description = input.description;

      if (Object.keys(changes).length === 0) return before;

      const [updated] = await ctx.db
        .update(channels)
        .set(changes)
        .where(and(eq(channels.id, input.id), eq(channels.workspaceId, ctx.workspace.id)))
        .returning(channelColumns);

      if (!updated) throw errors.notFound('channel');

      await recordActivity(ctx, {
        entityType: 'channel',
        entityId: updated.id,
        action: 'updated',
        oldValue: before.name,
        newValue: updated.name,
      });

      ctx.emit({
        topic: topics.channel(ctx.workspace.id, updated.id),
        type: 'channel.updated',
        payload: { id: updated.id, name: updated.name, topic: updated.topic },
      });

      return updated;
    }),

  /**
   * Archive a channel, or bring it back.
   *
   * `archived_at` has been filtered on by `list` since the schema was written
   * and set by nothing, so `includeArchived` was a switch between "everything"
   * and "everything". Archiving is the honest end of a channel: the history
   * stays readable and searchable, which is the whole reason a team keeps a
   * finished project's conversation rather than deleting it.
   */
  setArchived: workspaceProcedure
    .meta({
      permission: 'channel:manage',
      ai: {
        expose: true,
        description:
          'Archive a channel or restore one. Archiving hides it from the channel list while keeping every message readable and searchable. Prefer this over deleting a channel that is simply finished.',
        mutation: true,
        risk: 'medium',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid, archived: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const channel = await readVisibleChannel(ctx, input.id);

      if (channel.isDefault && input.archived) {
        throw errors.conflict(
          'The default channel cannot be archived — a workspace needs somewhere everyone can post.',
        );
      }

      const [updated] = await ctx.db
        .update(channels)
        .set({ archivedAt: input.archived ? new Date() : null })
        .where(and(eq(channels.id, input.id), eq(channels.workspaceId, ctx.workspace.id)))
        .returning(channelColumns);

      if (!updated) throw errors.notFound('channel');

      await recordActivity(ctx, {
        entityType: 'channel',
        entityId: updated.id,
        action: input.archived ? 'archived' : 'restored',
        newValue: updated.name,
      });

      ctx.emit({
        topic: topics.workspace(ctx.workspace.id),
        type: 'channel.updated',
        payload: { id: updated.id, archived: input.archived },
      });

      return updated;
    }),

  /**
   * The caller's own preferences for one channel: mute, star, notification
   * level.
   *
   * Three columns that were read and written by nothing. Only the caller's own
   * row is ever touched — there is no shape of call here that could mute
   * somebody else, which is why this needs `channel:read` rather than
   * `channel:manage`: it is a preference, not administration.
   */
  setPreferences: workspaceProcedure
    .meta({
      permission: 'channel:read',
      ai: {
        expose: true,
        description:
          'Set the caller’s own notification preferences for one channel — mute it, star it, or choose how much it notifies. Only ever affects the caller; it cannot change anyone else’s settings.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        isMuted: z.boolean().optional(),
        isStarred: z.boolean().optional(),
        notificationLevel: z.enum(['all', 'mentions', 'none']).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await readVisibleChannel(ctx, input.id);

      const changes: Record<string, unknown> = {};
      if (input.isMuted !== undefined) changes.isMuted = input.isMuted;
      if (input.isStarred !== undefined) changes.isStarred = input.isStarred;
      if (input.notificationLevel !== undefined) {
        changes.notificationLevel = input.notificationLevel;
      }

      if (Object.keys(changes).length === 0) return { ok: true };

      const [updated] = await ctx.db
        .update(channelMembers)
        .set(changes)
        .where(
          and(
            eq(channelMembers.channelId, input.id),
            // The caller, from the session. No input names a user, so there is
            // no argument that could point this at somebody else's row.
            eq(channelMembers.userId, ctx.actor.userId),
            isNull(channelMembers.leftAt),
          ),
        )
        .returning({ id: channelMembers.id });

      if (!updated) {
        throw errors.conflict('Join the channel before changing your notifications for it.');
      }

      return { ok: true };
    }),

  join: workspaceProcedure
    .meta({
      permission: 'channel:read',
      ai: {
        expose: true,
        description:
          'Join a public channel. Private channels cannot be joined this way — someone already in one has to add you.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      const channel = await readVisibleChannel(ctx, input.id);

      // `visibleTo` already passed, so a non-public channel here means the
      // caller is a member of it and has nothing to join.
      if (channel.type !== 'public') {
        throw errors.conflict('That channel is not open to join.');
      }

      const [existing] = await ctx.db
        .select({ id: channelMembers.id, leftAt: channelMembers.leftAt })
        .from(channelMembers)
        .where(
          and(eq(channelMembers.channelId, input.id), eq(channelMembers.userId, ctx.actor.userId)),
        )
        .limit(1);

      // Rejoining reuses the row rather than inserting a second one, because
      // `channel_members_channel_user_uq` would refuse it — and because the
      // read state on that row is worth keeping.
      if (existing) {
        if (!existing.leftAt) return { id: input.id, joined: false };
        await ctx.db
          .update(channelMembers)
          .set({ leftAt: null, joinedAt: new Date() })
          .where(eq(channelMembers.id, existing.id));
      } else {
        await ctx.db.insert(channelMembers).values({
          workspaceId: ctx.workspace.id,
          channelId: input.id,
          userId: ctx.actor.userId,
        });
      }

      ctx.emit({
        topic: topics.channel(ctx.workspace.id, input.id),
        type: 'channel.memberJoined',
        payload: { channelId: input.id, userId: ctx.actor.userId },
      });

      return { id: input.id, joined: true };
    }),

  leave: workspaceProcedure
    .meta({
      permission: 'channel:read',
      ai: {
        expose: true,
        description:
          'Leave a channel. The membership row is kept, so read state survives rejoining.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      await readVisibleChannel(ctx, input.id);

      const updated = await ctx.db
        .update(channelMembers)
        .set({ leftAt: new Date() })
        .where(
          and(
            eq(channelMembers.channelId, input.id),
            eq(channelMembers.userId, ctx.actor.userId),
            isNull(channelMembers.leftAt),
          ),
        )
        .returning({ id: channelMembers.id });

      if (updated.length === 0) return { id: input.id, left: false };

      ctx.emit({
        topic: topics.channel(ctx.workspace.id, input.id),
        type: 'channel.memberLeft',
        payload: { channelId: input.id, userId: ctx.actor.userId },
      });

      return { id: input.id, left: true };
    }),

  members: workspaceProcedure
    .meta({
      permission: 'channel:read',
      ai: {
        expose: true,
        description:
          'List the people in one channel, with their role in it. Use this to answer who can see a conversation before posting to it, or to find a mention target. Scoped to the channel — workspace.members is the whole workspace.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .query(async ({ ctx, input }) => {
      await readVisibleChannel(ctx, input.id);

      const rows = await ctx.db
        .select({
          userId: channelMembers.userId,
          role: channelMembers.role,
          joinedAt: channelMembers.joinedAt,
          name: users.name,
          email: users.email,
          image: users.image,
        })
        .from(channelMembers)
        .innerJoin(users, eq(users.id, channelMembers.userId))
        .where(and(eq(channelMembers.channelId, input.id), isNull(channelMembers.leftAt)))
        .orderBy(asc(users.name), asc(channelMembers.userId));

      return { members: rows };
    }),
});

/** `#Design System` becomes `design-system`. */
function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

/**
 * Who is in a direct message, so the interface can name it.
 *
 * A DM has no name by constraint — `channels_named_unless_dm_ck` allows the
 * null precisely for these — because the name is the people in it, and storing
 * it would go stale the moment somebody changes theirs.
 *
 * One query for the whole page rather than one per channel: a sidebar of
 * twenty conversations should not be twenty round trips.
 */
async function withParticipants<T extends { id: string; type: string; name: string | null }>(
  ctx: WorkspaceContext,
  rows: T[],
): Promise<(T & { participants: { userId: string; name: string }[] })[]> {
  const direct = rows.filter((row) => row.type === 'dm' || row.type === 'group_dm');
  if (direct.length === 0) return rows.map((row) => ({ ...row, participants: [] }));

  const people = await ctx.db
    .select({
      channelId: channelMembers.channelId,
      userId: channelMembers.userId,
      name: users.name,
    })
    .from(channelMembers)
    .innerJoin(users, eq(users.id, channelMembers.userId))
    .where(
      and(
        inArray(
          channelMembers.channelId,
          direct.map((row) => row.id),
        ),
        isNull(channelMembers.leftAt),
      ),
    );

  const byChannel = new Map<string, { userId: string; name: string }[]>();
  for (const person of people) {
    const list = byChannel.get(person.channelId) ?? [];
    // The caller is in every one of their own DMs, and naming a conversation
    // after yourself as well as the other person reads as a bug.
    if (person.userId !== ctx.actor.userId) list.push({ userId: person.userId, name: person.name });
    byChannel.set(person.channelId, list);
  }

  return rows.map((row) => ({ ...row, participants: byChannel.get(row.id) ?? [] }));
}
