import type { Services } from '../services.js';
import type { SignIn } from '../sign-in.js';
import { type RouteHandler, json } from './respond.js';

/**
 * `GET /api/health`: liveness and readiness.
 *
 * The compose healthcheck, the installer's readiness wait and the release smoke
 * test all poll this, so it must stay cheap and must not require
 * authentication. It touches the database, because a server that cannot reach
 * Postgres is not ready even though its event loop is fine.
 */
export function healthRoute(services: Services): RouteHandler {
  return async () => {
    try {
      await services.db.execute('SELECT 1');
    } catch {
      // 503, not 500: this is "not ready yet", which is exactly what an
      // orchestrator should retry rather than restart. The database is the one
      // dependency the app genuinely cannot serve without.
      return json(503, { status: 'unhealthy', database: 'unreachable' });
    }

    // Storage or sign-in being down is reported, not fatal. Returning 503 here
    // would make an orchestrator restart a server that is answering every
    // request except uploads or new sign-ins, which fixes nothing and takes the
    // rest down with it. Signed-in people keep working without GoTrue.
    const auth = await signInHealth(services.signIn);
    return json(200, {
      status: services.storageReady && auth !== 'unreachable' ? 'ok' : 'degraded',
      database: 'ok',
      storage: services.storageReady ? 'ok' : 'unreachable',
      auth,
      realtime: services.realtimeMode,
      // Configured, not probed: an SMTP round trip per health check would be a
      // cost on someone else's server.
      mail: services.mailer ? 'smtp' : 'off',
      environment: services.env.NODE_ENV,
    });
  };
}

/**
 * Whether the sign-in server answers. Self-hosted only: a hosted project is
 * Supabase's to watch, and probing it would need its key on every poll.
 */
async function signInHealth(
  signIn: SignIn | null,
): Promise<'ok' | 'unreachable' | 'hosted' | 'off'> {
  if (!signIn) return 'off';
  if (signIn.kind === 'hosted') return 'hosted';
  try {
    const response = await fetch(`${signIn.internalUrl.replace(/\/+$/, '')}/health`, {
      signal: AbortSignal.timeout(2000),
    });
    return response.ok ? 'ok' : 'unreachable';
  } catch {
    return 'unreachable';
  }
}
