'use client';

import { RealtimeProvider } from '@/components/realtime/RealtimeProvider';
import { ToastProvider } from '@/components/ui/Toast';
import { AuthProvider } from '@/lib/auth-client';
import type { AuthConfig } from '@/lib/auth/config';
import type { RealtimeConfig } from '@/lib/realtime/config';
import { createTrpcClient, trpc } from '@/lib/trpc';
import { IconContext } from '@phosphor-icons/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LazyMotion, MotionConfig, domMax } from 'motion/react';
import type { ReactNode } from 'react';
import { useState } from 'react';

const ICONS = { size: 18, weight: 'regular', color: 'currentColor' } as const;

/**
 * One QueryClient per browser session, created inside a `useState` initialiser
 * so a module-level singleton is never shared between requests on the server.
 */
export function Providers({
  auth,
  realtime,
  children,
}: {
  auth: AuthConfig;
  realtime: RealtimeConfig;
  children: ReactNode;
}) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            // Changes arrive over the socket, so refetching on every window
            // focus is noise.
            refetchOnWindowFocus: false,
            staleTime: 15_000,
            retry: 1,
          },
        },
      }),
  );
  const [client] = useState(() => createTrpcClient());

  return (
    <trpc.Provider client={client} queryClient={queryClient}>
      <QueryClientProvider client={queryClient}>
        <AuthProvider config={auth}>
          {/*
          Inside the query provider, because a live event's job is to invalidate
          a query — the socket has to be able to reach the cache that events are
          about.
        */}
          <RealtimeProvider edgeUrl={realtime.edgeUrl}>
            {/*
            One icon set, one default: 18px, regular weight, the current text
            colour. Components override the size where a surface needs it and
            switch to `fill` for the active state, never to another library.
          */}
            <IconContext.Provider value={ICONS}>
              {/*
              Motion for React, loaded once through `LazyMotion` and the
              small `m` component. `domMax` because toasts restack and the
              Cmd K highlight slides between rows, which are layout
              animations. `reducedMotion="user"` follows the OS setting, as
              the CSS block in globals.css does. Neither renders an element.
            */}
              <LazyMotion features={domMax} strict>
                <MotionConfig reducedMotion="user">
                  <ToastProvider>{children}</ToastProvider>
                </MotionConfig>
              </LazyMotion>
            </IconContext.Provider>
          </RealtimeProvider>
        </AuthProvider>
      </QueryClientProvider>
    </trpc.Provider>
  );
}
