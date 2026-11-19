/**
 * `@stoop/server-core/hosted`: what the hosted route handler imports, and
 * nothing else. Loaded lazily by `apps/web/app/api/[...path]/route.ts`, only
 * when `STOOP_HOSTED=true`.
 */

export { type HostedApp, type HostedOverrides, createHostedApp, trustedRequest } from './hosted.js';
export { EnvError } from './env.js';
export { type HostedEnv, loadHostedEnv } from './hosted-env.js';
