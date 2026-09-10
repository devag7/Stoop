import {
  type SQL,
  and,
  desc,
  eq,
  gte,
  isNull,
  lte,
  sql,
  sum,
  timeEntries,
  workItems,
} from '@sprintwire/db';
import { errors } from '@sprintwire/shared';
import { z } from 'zod';

import type { WorkspaceContext } from '../context.js';
import { router, workspaceProcedure } from '../trpc.js';

/**
 * Time tracking and timesheets.
 *
 * Tier A parity, and `time_entries` has carried a running-timer shape since
 * migration 0001 with nothing able to write a row.
 *
 * ## Your own hours, by default
 *
 * Every read is scoped to the caller unless they hold `time:read_all`, which
 * only admins do. A timesheet is a record *about a person* — how long they
 * worked, on what, and whether it was billable — and "everyone can see
 * everyone's hours" is a decision a workspace should make deliberately rather
 * than inherit from a schema.
 *
 * Writing is always the caller's own. No input names a user, so there is no
 * shape of call that logs hours against a colleague. `time:log` is also in the
 * agent-denied set: billable hours attributed to a named person are the one
 * record here with money attached, and an agent writing them is a forgery
 * rather than an errand.
 *
 * ## One running timer
 *
 * A timer is an entry with `ended_at` null. Starting a second one while the
 * first runs is refused rather than silently closing the first, because the
 * two are different intentions and guessing produces a lost afternoon.
 */

const uuid = z.string().uuid();

const ENTRY_COLUMNS = {
  id: timeEntries.id,
  projectId: timeEntries.projectId,
  workItemId: timeEntries.workItemId,
  userId: timeEntries.userId,
  description: timeEntries.description,
  startedAt: timeEntries.startedAt,
  endedAt: timeEntries.endedAt,
  durationSeconds: timeEntries.durationSeconds,
  isBillable: timeEntries.isBillable,
  source: timeEntries.source,
  createdAt: timeEntries.createdAt,
} as const;

/** Seconds between two instants, never negative. */
function secondsBetween(from: Date, to: Date): number {
  return Math.max(0, Math.round((to.getTime() - from.getTime()) / 1000));
}

/**
 * The item time is being logged against, and the project it belongs to.
 *
 * Both columns are NOT NULL, so an entry always names an item — you cannot log
 * time to "the project, generally". The project is read off the item rather
 * than taken from the caller: a caller-supplied project id is one that can
 * disagree with the item's, and a timesheet that attributes an hour to the
 * wrong project is a wrong invoice.
 */
async function itemFor(
  ctx: { db: WorkspaceContext['db']; workspace: { id: string } },
  workItemId: string,
): Promise<{ id: string; projectId: string }> {
  const [item] = await ctx.db
    .select({ id: workItems.id, projectId: workItems.projectId })
    .from(workItems)
    .where(
      and(
        eq(workItems.id, workItemId),
        eq(workItems.workspaceId, ctx.workspace.id),
        isNull(workItems.deletedAt),
      ),
    )
    .limit(1);

  if (!item) throw errors.notFound('work item');
  return item;
}

export const timeRouter = router({
  list: workspaceProcedure
    .meta({
      // Reading, not logging. `time:log` is agent-denied because writing hours
      // under somebody's name is a forgery; "how long did this take" is an
      // ordinary question, and an exposed tool whose permission no agent can
      // hold is one the model picks and is always refused.
      permission: 'work_item:read',
      ai: {
        expose: true,
        description:
          'List time entries. Returns only the caller’s own unless they can read everyone’s. Use this to answer how long something took, or what a week went on.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        workItemId: uuid.optional(),
        projectId: uuid.optional(),
        /** Somebody else's, which needs `time:read_all`. */
        userId: uuid.optional(),
        from: z.coerce.date().optional(),
        to: z.coerce.date().optional(),
        limit: z.number().int().min(1).max(500).default(100),
      }),
    )
    .query(async ({ ctx, input }) => {
      const mayReadAll = ctx.role === 'admin' || ctx.role === 'owner';
      if (input.userId && input.userId !== ctx.actor.userId && !mayReadAll) {
        throw errors.forbidden("read another person's time entries");
      }

      const where: SQL[] = [
        eq(timeEntries.workspaceId, ctx.workspace.id),
        isNull(timeEntries.deletedAt),
      ];

      // The default is always the caller. An unscoped timesheet read is the
      // failure this guards, and defaulting to "everyone" for an admin would
      // make the common call the surprising one.
      where.push(eq(timeEntries.userId, input.userId ?? ctx.actor.userId));

      if (input.workItemId) where.push(eq(timeEntries.workItemId, input.workItemId));
      if (input.projectId) where.push(eq(timeEntries.projectId, input.projectId));
      if (input.from) where.push(gte(timeEntries.startedAt, input.from));
      if (input.to) where.push(lte(timeEntries.startedAt, input.to));

      const entries = await ctx.db
        .select(ENTRY_COLUMNS)
        .from(timeEntries)
        .where(and(...where))
        .orderBy(desc(timeEntries.startedAt))
        .limit(input.limit);

      // Summed in the database over the same predicate, not by adding up the
      // page — a limit of 100 would otherwise report a week's total as
      // whatever the first hundred rows happened to be.
      const [totals] = await ctx.db
        .select({
          totalSeconds: sum(timeEntries.durationSeconds),
          billableSeconds: sql<string>`coalesce(sum(${timeEntries.durationSeconds}) filter (where ${timeEntries.isBillable}), 0)`,
        })
        .from(timeEntries)
        .where(and(...where));

      return {
        entries,
        totalSeconds: Number(totals?.totalSeconds ?? 0),
        billableSeconds: Number(totals?.billableSeconds ?? 0),
      };
    }),

  /** The entry still running, if there is one. */
  running: workspaceProcedure
    .meta({
      permission: 'work_item:read',
      ai: {
        expose: true,
        description:
          'The caller’s currently running timer, or null. Check this before starting one — a second timer is refused while the first runs.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional() }))
    .query(async ({ ctx }) => {
      const [entry] = await ctx.db
        .select(ENTRY_COLUMNS)
        .from(timeEntries)
        .where(
          and(
            eq(timeEntries.workspaceId, ctx.workspace.id),
            eq(timeEntries.userId, ctx.actor.userId),
            isNull(timeEntries.endedAt),
            isNull(timeEntries.deletedAt),
          ),
        )
        .limit(1);

      return { entry: entry ?? null };
    }),

  start: workspaceProcedure
    .meta({ permission: 'time:log' })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        /** Required: every entry names an item, and the project comes from it. */
        workItemId: uuid,
        description: z.string().trim().max(500).optional(),
        isBillable: z.boolean().default(false),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const item = await itemFor(ctx, input.workItemId);

      const [running] = await ctx.db
        .select({ id: timeEntries.id })
        .from(timeEntries)
        .where(
          and(
            eq(timeEntries.workspaceId, ctx.workspace.id),
            eq(timeEntries.userId, ctx.actor.userId),
            isNull(timeEntries.endedAt),
            isNull(timeEntries.deletedAt),
          ),
        )
        .limit(1);

      // Refused rather than auto-stopping the first. Starting a second timer
      // and silently closing the first is a guess, and the guess costs
      // somebody an afternoon they cannot reconstruct.
      if (running) {
        throw errors.conflict('A timer is already running. Stop it before starting another.', {
          runningEntryId: running.id,
        });
      }

      const [created] = await ctx.db
        .insert(timeEntries)
        .values({
          workspaceId: ctx.workspace.id,
          workItemId: item.id,
          projectId: item.projectId,
          // Always the caller. No input names a user.
          userId: ctx.actor.userId,
          ...(input.description ? { description: input.description } : {}),
          startedAt: new Date(),
          isBillable: input.isBillable,
          source: 'timer',
        })
        .returning(ENTRY_COLUMNS);

      if (!created) throw errors.internal('the time entry insert returned no row');
      return created;
    }),

  stop: workspaceProcedure
    .meta({ permission: 'time:log' })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid.optional() }))
    .mutation(async ({ ctx, input }) => {
      const where: SQL[] = [
        eq(timeEntries.workspaceId, ctx.workspace.id),
        eq(timeEntries.userId, ctx.actor.userId),
        isNull(timeEntries.endedAt),
        isNull(timeEntries.deletedAt),
      ];
      if (input.id) where.push(eq(timeEntries.id, input.id));

      const [running] = await ctx.db
        .select({ id: timeEntries.id, startedAt: timeEntries.startedAt })
        .from(timeEntries)
        .where(and(...where))
        .limit(1);

      if (!running) throw errors.notFound('running timer');

      const endedAt = new Date();
      const [stopped] = await ctx.db
        .update(timeEntries)
        .set({
          endedAt,
          // Computed here rather than left to the client: a duration the
          // caller supplies is a duration the caller can choose, and this is a
          // billing record.
          durationSeconds: secondsBetween(running.startedAt, endedAt),
        })
        .where(and(eq(timeEntries.id, running.id), eq(timeEntries.workspaceId, ctx.workspace.id)))
        .returning(ENTRY_COLUMNS);

      if (!stopped) throw errors.notFound('running timer');
      return stopped;
    }),

  /** An entry for work already done, entered by hand. */
  log: workspaceProcedure
    .meta({ permission: 'time:log' })
    .input(
      z
        .object({
          workspaceId: uuid.optional(),
          workItemId: uuid,
          description: z.string().trim().max(500).optional(),
          startedAt: z.coerce.date(),
          endedAt: z.coerce.date(),
          isBillable: z.boolean().default(false),
        })
        .refine((value) => value.endedAt > value.startedAt, 'the end has to come after the start'),
    )
    .mutation(async ({ ctx, input }) => {
      const item = await itemFor(ctx, input.workItemId);

      const [created] = await ctx.db
        .insert(timeEntries)
        .values({
          workspaceId: ctx.workspace.id,
          workItemId: item.id,
          projectId: item.projectId,
          userId: ctx.actor.userId,
          ...(input.description ? { description: input.description } : {}),
          startedAt: input.startedAt,
          endedAt: input.endedAt,
          durationSeconds: secondsBetween(input.startedAt, input.endedAt),
          isBillable: input.isBillable,
          source: 'manual',
        })
        .returning(ENTRY_COLUMNS);

      if (!created) throw errors.internal('the time entry insert returned no row');
      return created;
    }),

  remove: workspaceProcedure
    .meta({ permission: 'time:log' })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .mutation(async ({ ctx, input }) => {
      const [removed] = await ctx.db
        .update(timeEntries)
        .set({ deletedAt: new Date() })
        .where(
          and(
            eq(timeEntries.id, input.id),
            eq(timeEntries.workspaceId, ctx.workspace.id),
            // Your own only, at every role. Deleting somebody's timesheet entry
            // changes what they are paid for.
            eq(timeEntries.userId, ctx.actor.userId),
            isNull(timeEntries.deletedAt),
          ),
        )
        .returning({ id: timeEntries.id });

      if (!removed) throw errors.notFound('time entry');
      return removed;
    }),
});
