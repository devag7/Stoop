/**
 * The server, minus the framework.
 *
 * Everything the API needs that is not Fastify: the environment, sealing
 * provider keys, object storage, rate limits, choosing a sign-in server, the
 * model adapters and the agent driver, the scheduled-agent and due-job passes,
 * and the document text mirror. `apps/server` (self-host, Fastify) and the
 * hosted route handler in `apps/web` both build on it, so each of these exists
 * once.
 */

export { createAiGateway, type Fetch } from './ai/index.js';
export {
  type AgentDriver,
  type AgentDriverOptions,
  type TurnRequest,
  createAgentDriver,
  turnRequestSchema,
} from './ai/driver.js';
export {
  type Scheduler,
  type SchedulerOptions,
  createScheduler,
  startScheduler,
} from './ai/scheduler.js';
export { COLLAB_FRAGMENT, extractText } from './collab-text.js';
export { type Env, EnvError, envSchema, loadEnv } from './env.js';
export { type Jobs, type JobsOptions, startJobs } from './jobs/index.js';
export { type Log, REDACTED_PATHS } from './log.js';
export { createMemoryRateLimiter } from './rate-limit.js';
export { createSecretSealer } from './secrets.js';
export { type SignIn, type SignInOptions, signInFromEnv, signInOptions } from './sign-in.js';
export { createStorageClient, createStorageSigner, ensureBucket } from './storage.js';
export { type ServiceInputs, type Services, createServices } from './services.js';
export { createRequestContext, trpcErrorLogger, trpcResponseMeta } from './trpc-context.js';
export { type RouteHandler, type RouteInfo, json } from './http/respond.js';
export { aiToolsRoute, aiTurnRoute } from './http/ai.js';
export { healthRoute } from './http/health.js';
export { redeemInvitationRoute } from './http/invitations.js';
export { MEDIA_PREFIX, mediaRoute } from './http/media.js';
export { signInOptionsRoute } from './http/sign-in-options.js';
export {
  attemptLimiterFrom,
  createPostgresRateLimiter,
  createTieredRateLimiter,
} from './postgres-rate-limit.js';
export { createTicketIssuer } from './tickets.js';
export { type Clock, type ClockOptions, createClock } from './clock.js';
export {
  edgeAuthorizeRoute,
  edgeCollabLoadRoute,
  edgeCollabSaveRoute,
  edgeTickRoute,
} from './http/internal.js';
