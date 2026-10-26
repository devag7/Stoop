/**
 * The clock for everything scheduled: agents, Send later, reminders.
 *
 * Self-host runs these on timers inside the app process. Hosted mode has no
 * process that lives between requests, so one Durable Object keeps an alarm
 * and, when it fires, asks the app to run one bounded pass (`/api/internal/tick`).
 * The app answers with when the next thing is due, and the alarm is set for
 * exactly then — never later than a minute, so something scheduled by a path
 * that forgot to poke the ticker is still at most a minute late.
 *
 * The Worker's cron trigger is only a backstop that makes sure an alarm exists.
 */

import { DurableObject } from 'cloudflare:workers';

import { createAppClient } from './app-client.js';
import type { Env } from './env.js';
import { MAX_SLEEP_MS, MIN_SLEEP_MS, nextWake } from './ticker-schedule.js';

export class Ticker extends DurableObject<Env> {
  override async alarm(): Promise<void> {
    const app = createAppClient({
      apiOrigin: this.env.API_ORIGIN,
      secret: this.env.EDGE_INTERNAL_KEY,
    });
    let wake = Date.now() + MAX_SLEEP_MS;
    try {
      wake = nextWake(await app.tick(), Date.now());
    } catch (error) {
      // The app is deploying, or down. Try again in a minute rather than hammering it.
      console.warn('ticker: tick failed', String(error));
    }
    await this.ctx.storage.setAlarm(wake);
  }

  /** Wake no later than `at`. */
  async poke(at: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    const target = Math.max(at, Date.now());
    if (current === null || target < current) await this.ctx.storage.setAlarm(target);
  }

  /** Make sure an alarm exists. Called by the cron backstop. */
  async ensure(): Promise<void> {
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(Date.now() + MIN_SLEEP_MS);
    }
  }
}
