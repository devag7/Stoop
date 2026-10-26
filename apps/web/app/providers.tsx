'use client';

import { RealtimeProvider } from '@/components/realtime/RealtimeProvider';
import { ToastProvider } from '@/components/ui/Toast';
import { createTrpcClient, trpc } from '@/lib/trpc';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useState } from 'react';

/**
 * One QueryClient per browser session, created inside a `useState` initialiser
 * so a module-level singleton is never shared between requests on the server.
 */
export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            // A board is a shared surface; refetching on every window focus is
            // noise once Phase 2 pushes changes over the socket.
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
        {/*
          Inside the query provider, because a live event's job is to invalidate
          a query — the socket has to be able to reach the cache that events are
          about.
        */}
        <RealtimeProvider>
          <ToastProvider>{children}</ToastProvider>
        </RealtimeProvider>
      </QueryClientProvider>
    </trpc.Provider>
  );
}
