import { appRouter, createCallerFactory } from '@stoop/api';
import type { Context } from '@stoop/api';
import { type Database, sql } from '@stoop/db';
import type { RealtimeBus } from '@stoop/realtime';
import { CronExpressionParser } from 'cron-parser';
import type { Log } from '../log.js';

import type { AgentDriver } from './driver.js';

/**
 * Scheduled agents, run in this process (PROJECT.md §7).
 *
 * In-process because the four-container rule outranks the convenience of a
 * worker (§13). A timer, a claim, and the same driver the web assistant uses —
 * so a scheduled run and a typed question take exactly the same path through
 * the procedure layer, and neither can do anything the other cannot.
 *
 * ## What is privileged here, and what is not
 *
 * "Which agents are due?" spans workspaces, so it cannot be asked with a
 * workspace scope set — and `agents` is under the FORCE'd isolation policy. The
 * claim goes through a SECURITY DEFINER function for that reason (migration
 * 0008), and it is the *only* privileged thing the scheduler does. Everything
 * the agent then does runs as the member named by `run_as_user_id`, through the
 * choke point, bounded by `agentCan` and by confirm-before-write.
 *
 * ## The part that decides whether this is safe
 *
 * An unattended run has nobody to approve anything. So a mutation the agent
 * proposes does not execute: it is recorded as a proposal, reported to the
 * delivery target, and a person approves it later or it expires.
 *
 * `agents.auto_approve_tools` is deliberately *not* honoured yet, and the
 * column being there is not the same as it working. Honouring it means deciding
 * who the approver is for a change nobody will see before it happens, and the
 * only defensible answer — the person who created the agent, at creation time,
 * for a named tool, with `risk: 'destructive'` excluded outright — is a
 * mechanism rather than a flag. Reading the list here and calling it approval
 * would grant unattended writes on the strength of a column somebody set once,
 * which is precisely what confirm-before-write exists to prevent. So for now
 * every mutation a scheduled agent proposes waits for a person, and that is
 * reported rather than silently dropped.
 */

/** How often the timer looks. A minute is the finest a cron expression resolves. */
const TICK_MS = 60_000;

/**
 * How long a claimed agent stays claimed.
 *
 * A process that dies mid-run leaves `next_run_at` at the lease, so the agent
 * retries once it expires rather than never running again. Long enough that a
 * slow run is not started twice; short enough that a crash is not a day's
 * outage.
 */
const LEASE_MINUTES = 15;

/** Claimed per tick. A bound on how much one instance takes on at once. */
export const AGENT_BATCH = 5;

interface DueAgent extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  name: string;
  prompt: string;
  provider: string | null;
  model: string | null;
  max_steps: number;
  cron_expression: string;
  timezone: string;
  tool_allowlist: string[] | null;
  auto_approve_tools: string[] | null;
  delivery_target: string;
  delivery_channel_id: string | null;
  run_as_user_id: string;
}

export interface SchedulerOptions {
  db: Database;
  agent: AgentDriver;
  /**
   * Where the delivered summary is announced. Without it the message lands in
   * the channel but nobody watching that channel sees it until they reload.
   */
  bus?: RealtimeBus;
  log: Log;
  /** Absent disables the scheduler entirely — see `createScheduler`. */
  enabled: boolean;
  /**
   * Agents claimed per pass. The hosted clock takes one at a time: a pass
   * must finish inside one serverless call, and the clock comes straight back
   * when a pass was full.
   */
  batch?: number;
}

export interface Scheduler {
  /** Run one pass. Exposed so a test can drive it without waiting a minute. */
  tick(now?: Date): Promise<number>;
  stop(): void;
}

export function createScheduler(options: SchedulerOptions): Scheduler {
  const { db, agent, log } = options;
  const createCaller = createCallerFactory(appRouter);
  let timer: NodeJS.Timeout | undefined;

  async function runOne(due: DueAgent, now: Date): Promise<void> {
    let status: 'success' | 'failure' = 'success';
    let failure: string | null = null;
    let summary = '';

    try {
      const result = await agent.run({
        workspaceId: due.workspace_id,
        userId: due.run_as_user_id,
        // The scheduler has no session; the run-as user's email is only used
        // for the wording of an approval request, so a placeholder that says
        // what it is beats looking one up.
        email: `agent:${due.name}`,
        role: 'member',
        prompt: due.prompt,
        provider: due.provider ?? 'anthropic',
        model: due.model ?? 'claude-sonnet-4-5',
        surface: 'scheduler',
        maxSteps: due.max_steps,
        ...(due.tool_allowlist?.length ? { allowTools: due.tool_allowlist } : {}),
      });

      summary = result.text;

      if (result.pendingApprovals.length > 0) {
        // Reported rather than swallowed. A scheduled run that quietly stopped
        // at an approval nobody was told about is a run that looks like it did
        // nothing, and the next thing anyone does is disable the agent.
        summary = [
          summary,
          '',
          `${result.pendingApprovals.length} change(s) are waiting for approval:`,
          ...result.pendingApprovals.map(
            (approval) => `  · ${approval.name} (${approval.risk}) — ${approval.approvalId}`,
          ),
        ]
          .join('\n')
          .trim();
      }

      if (summary && due.delivery_target === 'channel' && due.delivery_channel_id) {
        await deliver(due, summary);
      }
    } catch (error) {
      status = 'failure';
      failure = error instanceof Error ? error.message : String(error);
      log.error({ err: error, agent: due.id }, 'scheduled agent failed');
    }

    await finish(due, now, status, failure);
  }

  /**
   * Post the result where the person who created the agent said to.
   *
   * As a *human* actor, deliberately. The delivery is not something the model
   * chose — a person configured this channel when they created the agent — so
   * making it wait for an approval would mean a scheduled agent could never
   * report anything, which is the entire point of one.
   */
  async function deliver(due: DueAgent, body: string): Promise<void> {
    const context: Context = {
      db,
      session: { userId: due.run_as_user_id, email: `agent:${due.name}` },
      actor: { kind: 'human', userId: due.run_as_user_id },
      request: {},
      ...(options.bus ? { bus: options.bus } : {}),
      observed: {},
    };

    await createCaller(context).message.send({
      workspaceId: due.workspace_id,
      channelId: due.delivery_channel_id as string,
      body: `**${due.name}**\n\n${body}`,
    });
  }

  async function finish(
    due: DueAgent,
    now: Date,
    ranAs: 'success' | 'failure',
    ranError: string | null,
  ): Promise<void> {
    let nextAt: Date | null = null;
    let status = ranAs;
    let failure = ranError;

    try {
      nextAt = CronExpressionParser.parse(due.cron_expression, {
        tz: due.timezone,
        currentDate: now,
      })
        .next()
        .toDate();
    } catch (error) {
      // An unparseable expression must stop the agent, not retry it every
      // minute forever. `next_run_at = null` takes it out of the claim query,
      // and the error is on the row where somebody will see it.
      //
      // This overrides a successful run deliberately: the turn may well have
      // worked, but an agent whose schedule cannot be read has no next
      // occurrence, and reporting that as success would hide it.
      failure = `Could not read the schedule "${due.cron_expression}" (${due.timezone}): ${
        error instanceof Error ? error.message : String(error)
      }`;
      status = 'failure';
      log.error({ agent: due.id }, failure);
    }

    // Bound parameters, not interpolation. The failure text is whatever a
    // provider or a procedure said, which makes it the one value here that is
    // not ours — and hand-escaping it correctly today says nothing about the
    // next person who adds a field.
    await db.execute(sql`
      select public.stoop_finish_agent_run(
        ${due.id}::uuid,
        ${nextAt ? nextAt.toISOString() : null}::timestamptz,
        ${status}::run_status,
        ${failure ? failure.slice(0, 1000) : null}
      )
    `);
  }

  return {
    async tick(now = new Date()) {
      const due = await db.execute<DueAgent>(sql`
        select * from public.stoop_claim_due_agents(
          ${now.toISOString()}::timestamptz,
          make_interval(mins => ${LEASE_MINUTES}),
          ${options.batch ?? AGENT_BATCH}
        )
      `);

      // Sequentially. Concurrency here would multiply a workspace's model spend
      // by the batch size at a moment nobody is watching, and the cadence of a
      // scheduled agent is measured in minutes.
      for (const row of due) await runOne(row, now);

      if (due.length > 0) log.info({ count: due.length }, 'ran scheduled agents');
      return due.length;
    },

    stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
    },
  };
}

/**
 * Start the timer, unless this process should not have one.
 *
 * Returns a stopped scheduler when disabled, so callers do not branch. The
 * `unref` matters: a timer that keeps the event loop alive turns a graceful
 * shutdown into a minute-long wait.
 */
export function startScheduler(options: SchedulerOptions): Scheduler {
  const scheduler = createScheduler(options);
  if (!options.enabled) return scheduler;

  const timer = setInterval(() => {
    void scheduler.tick().catch((error: unknown) => {
      options.log.error({ err: error }, 'the agent scheduler tick failed');
    });
  }, TICK_MS);

  timer.unref();
  const stop = scheduler.stop;
  return {
    tick: scheduler.tick,
    stop() {
      clearInterval(timer);
      stop();
    },
  };
}
