import {
  type AiGateway,
  type Context,
  type RateLimiter,
  type SecretSealer,
  type StorageSigner,
  type TicketIssuer,
  appRouter,
} from '@stoop/api';
import { type AttemptLimiter, AuthAttemptLimiter, type ResolveActorDeps } from '@stoop/auth';
import type { Database } from '@stoop/db';
import { createSmtpMailer, fromHeader } from '@stoop/mail';
import type { RealtimeBus } from '@stoop/realtime';

import { type AgentDriver, createAgentDriver } from './ai/driver.js';
import { createAiGateway } from './ai/index.js';
import type { Env } from './env.js';
import { createMemoryRateLimiter } from './rate-limit.js';
import { createSecretSealer } from './secrets.js';
import { type SignIn, signInFromEnv } from './sign-in.js';

/**
 * Everything a request needs, built once per process.
 *
 * Self-host builds it in `apps/server` beside Fastify; the hosted route handler
 * builds it once per serverless instance. The HTTP handlers in `http/` and the
 * tRPC context take it, so a route behaves the same whichever process serves
 * it.
 */
export interface Services {
  env: Env;
  db: Database;
  signIn: SignIn | null;
  /** What every request is resolved with: one place, so no route forgets a credential. */
  identity: ResolveActorDeps;
  /** Guesses at an API token, the setup link or an invitation, per address. */
  attempts: AttemptLimiter;
  limits: RateLimiter;
  secrets: SecretSealer;
  ai: AiGateway;
  agent: AgentDriver;
  mailer?: NonNullable<Context['mailer']>;
  storage?: StorageSigner;
  /** False when object storage did not answer at boot. Reported, never fatal. */
  storageReady: boolean;
  bus?: RealtimeBus;
  /** Edge tickets. Hosted only; self-host's own socket reads the cookie. */
  tickets?: TicketIssuer;
  /**
   * `EDGE_INTERNAL_KEY`: what the edge signs its calls back to the app with.
   * Hosted only; without it the internal endpoints answer 404.
   */
  edgeKey?: string;
  /** Hosted only: wake the edge's job clock by a time (see `Context['wake']`). */
  wake?: NonNullable<Context['wake']>;
  /** What `/api/health` reports as `realtime`. */
  realtimeMode: string;
}

export interface ServiceInputs {
  env: Env;
  db: Database;
  storage?: StorageSigner;
  storageReady?: boolean;
  /** Falls back to a per-process limiter: throttled rather than unlimited. */
  limits?: RateLimiter;
  /**
   * Guesses at credentials, per address. Defaults to this process's memory,
   * which is right for one process; the hosted app passes a shared one.
   */
  attempts?: AttemptLimiter;
  bus?: RealtimeBus;
  tickets?: TicketIssuer;
  edgeKey?: string;
  wake?: NonNullable<Context['wake']>;
  realtimeMode?: string;
}

export function createServices(inputs: ServiceInputs): Services {
  const { env, db, bus } = inputs;

  /**
   * Not optional the way storage and realtime are. `ENCRYPTION_MASTER_KEY` is
   * validated before this runs, so there is no degraded mode: a missing sealer
   * must refuse to store a provider key, never store one in the clear.
   */
  const secrets = createSecretSealer(env);
  const ai = createAiGateway();

  /**
   * Email from the app itself: invitations, for now.
   *
   * The same SMTP settings GoTrue sends its sign-up mail with. None means no
   * email, never a console stand-in: an invitation that only reached a log
   * would look sent to the admin who sent it. The invite screen shows the link
   * either way. Hosted Resend works here too, as `smtp.resend.com`.
   */
  const mailer =
    env.SMTP_HOST && env.MAIL_FROM_ADDRESS
      ? createSmtpMailer({
          host: env.SMTP_HOST,
          ...(env.SMTP_PORT ? { port: env.SMTP_PORT } : {}),
          ...(env.SMTP_USER ? { user: env.SMTP_USER } : {}),
          ...(env.SMTP_PASSWORD ? { password: env.SMTP_PASSWORD } : {}),
          from: fromHeader(env.MAIL_FROM_NAME, env.MAIL_FROM_ADDRESS),
        })
      : undefined;

  /**
   * Supabase Auth: the one way people sign in. Without it, only API tokens
   * work, and `/api/health` reports `auth: off`.
   */
  const signIn = signInFromEnv(env);
  const attempts = inputs.attempts ?? new AuthAttemptLimiter(env.AUTH_ATTEMPTS_PER_MINUTE);

  return {
    env,
    db,
    signIn,
    identity: { db, limiter: attempts, ...(signIn ? { supabase: signIn.readCookie } : {}) },
    attempts,
    limits: inputs.limits ?? createMemoryRateLimiter(),
    secrets,
    ai,
    /**
     * The assistant. Built once: the tool registry is a read of the router.
     * Given the bus, so a change the assistant makes (once approved) reaches
     * open tabs like any other write.
     */
    agent: createAgentDriver({ db, router: appRouter, secrets, ai, ...(bus ? { bus } : {}) }),
    ...(mailer ? { mailer } : {}),
    ...(inputs.storage ? { storage: inputs.storage } : {}),
    storageReady: inputs.storageReady ?? true,
    ...(bus ? { bus } : {}),
    ...(inputs.tickets ? { tickets: inputs.tickets } : {}),
    ...(inputs.edgeKey ? { edgeKey: inputs.edgeKey } : {}),
    ...(inputs.wake ? { wake: inputs.wake } : {}),
    realtimeMode: inputs.realtimeMode ?? (bus ? 'valkey' : 'off'),
  };
}
