import { appRouter, createCallerFactory } from '@stoop/api';
import { resolveActor } from '@stoop/auth';

import { turnRequestSchema } from '../ai/driver.js';
import type { Services } from '../services.js';
import { type RouteHandler, json, readJson } from './respond.js';

/**
 * The caller's role in the workspace, resolved through the procedure layer
 * rather than read here: a membership check written a second time is a
 * membership check that can disagree with the first.
 */
async function membershipOf(
  services: Services,
  resolved: Awaited<ReturnType<typeof resolveActor>>,
  workspaceId: string,
) {
  if (!resolved.session || !resolved.actor) return null;
  return createCallerFactory(appRouter)({
    db: services.db,
    session: resolved.session,
    actor: resolved.actor,
    request: resolved.request,
    observed: {},
  })
    .workspace.byId({ workspaceId, id: workspaceId })
    .catch(() => null);
}

/**
 * `POST /api/ai/turn`: one assistant turn.
 *
 * Outside tRPC, and it has to be: a procedure runs its whole body in one
 * transaction, so a turn that wrote at step one and finished at step five would
 * hold that row's locks across every model round trip in between. The driver
 * makes each tool call its own short caller instead, and every database touch
 * is still a procedure.
 *
 * Authenticated exactly like tRPC is, through `resolveActor`, so a session
 * cookie or an API token both work and neither is trusted further than the
 * procedure layer trusts it.
 */
export function aiTurnRoute(services: Services): RouteHandler {
  return async (request) => {
    const body = await readJson(request);
    const resolved = await resolveActor(request, services.identity);
    if (!resolved.session || !resolved.actor) {
      return json(401, { error: 'Sign in to continue.' });
    }

    const parsed = turnRequestSchema.safeParse(body);
    if (!parsed.success) {
      return json(400, {
        error: 'Some values were not valid.',
        fieldErrors: parsed.error.flatten().fieldErrors,
      });
    }

    const membership = await membershipOf(services, resolved, parsed.data.workspaceId);
    if (!membership) {
      // Not found rather than forbidden: a workspace id must not be confirmable
      // by probing it.
      return json(404, { error: 'That workspace does not exist.' });
    }

    const result = await services.agent.run({
      ...parsed.data,
      userId: resolved.actor.userId,
      email: resolved.session.email,
      role: membership.role,
      surface: 'web',
    });
    return json(200, result);
  };
}

/**
 * `GET /api/ai/tools?workspaceId=`: the tools this caller may use there.
 *
 * Served rather than derived by the client: an MCP binary compiled against a
 * different version of the router would otherwise advertise tools this server
 * does not have. Narrowed by role as a courtesy; the choke point checks the
 * same permission again when the call arrives.
 */
export function aiToolsRoute(services: Services): RouteHandler {
  return async (request) => {
    const resolved = await resolveActor(request, services.identity);
    if (!resolved.session || !resolved.actor) {
      return json(401, { error: 'Sign in to continue.' });
    }

    const workspaceId = new URL(request.url).searchParams.get('workspaceId');
    if (!workspaceId) return json(400, { error: 'workspaceId is required.' });

    const membership = await membershipOf(services, resolved, workspaceId);
    if (!membership) return json(404, { error: 'That workspace does not exist.' });

    return json(200, {
      workspace: { id: membership.id, slug: membership.slug, name: membership.name },
      tools: services.agent.toolsFor(membership.role),
    });
  };
}
