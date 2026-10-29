'use client';

import { fence } from '@/components/realtime/RealtimeProvider';
import { whenAuthReady } from '@/lib/auth-client';
import { readSeqHeader } from '@/lib/realtime/fence';
import type { AppRouter } from '@stoop/api';
import { httpBatchLink } from '@trpc/client';
import { createTRPCReact } from '@trpc/react-query';
import type { inferRouterInputs, inferRouterOutputs } from '@trpc/server';
import superjson from 'superjson';

/**
 * The typed client.
 *
 * `AppRouter` is imported as a type, so none of the server's dependency tree —
 * Drizzle, pg, the RBAC middleware — is reachable from here. What crosses the
 * boundary is the shape of the API and nothing else, which is the whole reason
 * the procedure layer is worth having (docs/PROJECT.md §4).
 */
export const trpc = createTRPCReact<AppRouter>();

export type RouterInputs = inferRouterInputs<AppRouter>;
export type RouterOutputs = inferRouterOutputs<AppRouter>;

/**
 * Always relative in the browser: same origin, so the session cookie is sent
 * without a CORS preflight. On the server (RSC prefetch, or a future SSR pass)
 * a relative URL has nothing to resolve against, so fall back to the local API
 * process — see the rewrite in `next.config.ts`.
 */
function apiUrl(): string {
  if (typeof window !== 'undefined') return '/api/trpc';
  const origin = process.env.STOOP_API_ORIGIN ?? 'http://127.0.0.1:3000';
  return `${origin}/api/trpc`;
}

export function createTrpcClient() {
  return trpc.createClient({
    links: [
      httpBatchLink({
        url: apiUrl(),
        // superjson so `Date` survives the wire. The server declares the same
        // transformer; a mismatch here silently turns every timestamp into a
        // string, which is the kind of bug that only shows up in a date filter.
        transformer: superjson,
        /**
         * Read the workspace write counter off every response.
         *
         * This is where the server's `x-stoop-seq` becomes the client's
         * fence. A live event at or below it is the echo of a change this tab
         * just made, and gets dropped before it reaches a component — which is
         * what stops a card the user dragged from settling twice.
         *
         * Done in the transport rather than per query on purpose: the header
         * belongs to the HTTP response, and a batch shares one. Threading it
         * through the procedure outputs would have meant changing the return
         * type of every procedure to carry a transport detail.
         */
        async fetch(input, init) {
          // An expired access token is refreshed when the page loads; a request
          // sent before that finishes would be answered as signed out.
          await whenAuthReady();
          const response = await fetch(input, { ...init, credentials: 'include' });
          const seq = readSeqHeader(response);
          if (seq !== undefined) {
            // The header reports one number for the request. Which workspace it
            // belongs to is not in it — but a tab only ever has one workspace in
            // view, and the fence is keyed by the workspace the caller asks
            // about, so recording it against the active one is exact for the
            // case that exists and harmlessly ignored for any other.
            const workspaceId = activeWorkspaceId();
            if (workspaceId) fence.record(workspaceId, seq);
          }
          return response;
        },
      }),
    ],
  });
}

/**
 * Which workspace this tab is looking at.
 *
 * The URL is the source of truth — every workspace-scoped page lives under
 * `/w/<slug>/…`, and it is the only thing available inside a transport that
 * runs beneath React and has no access to a route param or a context.
 *
 * It is a slug, and the fence is keyed by id, so `RealtimeProvider` maps one to
 * the other once the workspace resolves. Until it does there is nothing to
 * suppress: a tab with no workspace on screen has made no writes to echo.
 */
let activeWorkspace: string | undefined;

/** Called by the page that resolved a slug to an id. */
export function setActiveWorkspaceId(workspaceId: string | undefined): void {
  activeWorkspace = workspaceId;
}

function activeWorkspaceId(): string | undefined {
  return activeWorkspace;
}
