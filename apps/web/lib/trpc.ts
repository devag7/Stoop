'use client';

import { whenAuthReady } from '@/lib/auth-client';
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
        async fetch(input, init) {
          // An expired access token is refreshed when the page loads; a request
          // sent before that finishes would be answered as signed out.
          await whenAuthReady();
          return fetch(input, { ...init, credentials: 'include' });
        },
      }),
    ],
  });
}
