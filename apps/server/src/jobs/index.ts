import type { Database } from '@sprintwire/db';
import type { RealtimeBus } from '@sprintwire/realtime';
import type { FastifyBaseLogger } from 'fastify';

import { createReminderJob } from './reminders.js';
import { createScheduledMessageJob } from './scheduled-messages.js';

/**
 * The server's own clock: reminders coming due and scheduled messages going out.
 *
 * In-process for the same reason the agent scheduler is — the four-container
 * rule outranks the convenience of a worker. A few seconds is fine-grained
 * enough that "in 20 minutes" and "send at 9:00" feel exact, and each pass is
 * one indexed query that finds nothing almost every time.
 *
 * Every replica may run it: both claims take each row exactly once (migration
 * 0012), so this is a switch for where the work happens, not for correctness.
 */
const TICK_MS = 10_000;

export interface Jobs {
  /** Run one pass of everything. Exposed so a test can drive it without waiting. */
  tick(now?: Date): Promise<void>;
  stop(): void;
}

export interface JobsOptions {
  db: Database;
  bus?: RealtimeBus | undefined;
  log: FastifyBaseLogger;
  /** Absent disables the timer entirely; `tick` still works for a test. */
  enabled: boolean;
}

export function startJobs(options: JobsOptions): Jobs {
  const shared = { db: options.db, bus: options.bus, log: options.log };
  const reminders = createReminderJob(shared);
  const scheduled = createScheduledMessageJob(shared);
  let running = false;

  async function tick(now = new Date()): Promise<void> {
    // A pass that overruns its interval must not overlap the next one: the
    // claims would still be safe, but two passes racing is work for nothing.
    if (running) return;
    running = true;
    try {
      await reminders.tick(now);
      await scheduled.tick(now);
    } catch (error) {
      options.log.error({ err: error }, 'a timer pass failed');
    } finally {
      running = false;
    }
  }

  if (!options.enabled) return { tick, stop() {} };

  const timer = setInterval(() => void tick(), TICK_MS);
  // `unref`: a timer that keeps the event loop alive turns a graceful shutdown
  // into a wait.
  timer.unref();
  return { tick, stop: () => clearInterval(timer) };
}
