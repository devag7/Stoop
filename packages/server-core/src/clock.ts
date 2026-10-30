import { type Database, sql } from '@stoop/db';
import type { RealtimeBus } from '@stoop/realtime';

import type { AgentDriver } from './ai/driver.js';
import { createScheduler } from './ai/scheduler.js';
import { REMINDER_BATCH, createReminderJob } from './jobs/reminders.js';
import {
  SCHEDULED_BATCH,
  SCHEDULED_LEASE_MINUTES,
  createScheduledMessageJob,
} from './jobs/scheduled-messages.js';
import type { Log } from './log.js';

/**
 * Every due job, one pass at a time, for a host with no timers of its own.
 *
 * Self-host runs these on intervals in its process (`startJobs`,
 * `startScheduler`). The hosted app is serverless, so the edge's Ticker calls
 * `/api/internal/tick` instead, and this answers it: run what is due now, then
 * say when the next thing falls due (`nextDueAt`) and whether a batch came
 * back full (`more`), in which case the Ticker calls again in a second.
 */
/**
 * One scheduled agent per pass: a run is up to eight model calls, and the pass
 * has to fit in one serverless call (300 seconds). The clock comes straight
 * back for the next one. A run that still overruns is cut off; its claim's
 * lease (15 minutes) runs out and it is tried again, not lost.
 */
const HOSTED_AGENT_BATCH = 1;

export interface Clock {
  tick(now: Date): Promise<{ nextDueAt: string | null; more: boolean }>;
}

export interface ClockOptions {
  db: Database;
  bus?: RealtimeBus;
  log: Log;
  agent: AgentDriver;
  /** `DUE_JOBS_ENABLED`: reminders and scheduled messages. */
  jobs: boolean;
  /** `AGENT_SCHEDULER_ENABLED`: scheduled agents. */
  agents: boolean;
}

export function createClock(options: ClockOptions): Clock {
  const shared = { db: options.db, bus: options.bus, log: options.log };
  const reminders = createReminderJob(shared);
  const scheduled = createScheduledMessageJob(shared);
  const scheduler = createScheduler({
    db: options.db,
    agent: options.agent,
    ...(options.bus ? { bus: options.bus } : {}),
    log: options.log,
    enabled: false,
    batch: HOSTED_AGENT_BATCH,
  });

  return {
    async tick(now) {
      let more = false;
      if (options.jobs) {
        more = (await reminders.tick(now)) >= REMINDER_BATCH || more;
        more = (await scheduled.tick(now)) >= SCHEDULED_BATCH || more;
      }
      if (options.agents) {
        more = (await scheduler.tick(now)) >= HOSTED_AGENT_BATCH || more;
      }

      const [row] = await options.db.execute<{ next: Date | string | null }>(
        sql`select public.stoop_next_due_at(${options.jobs}, ${options.agents}, make_interval(mins => ${SCHEDULED_LEASE_MINUTES})) as next`,
      );
      const next = row?.next ?? null;
      return {
        nextDueAt: next === null ? null : new Date(next).toISOString(),
        more,
      };
    },
  };
}
