'use client';

import { useQuery } from '@tanstack/react-query';

import { signsInThroughSupabase } from '@/lib/auth-client';

/**
 * Whether this install still has no account, so the one-time setup link
 * works. False on a hosted project (no such route), and on any error: the
 * notice it drives is a hint, not a gate.
 */
export function useSetupNeeded() {
  return useQuery({
    queryKey: ['setup-needed'],
    staleTime: 60_000,
    retry: false,
    async queryFn(): Promise<boolean> {
      // Hosted, there is no setup link and no route to ask: every sign-in page
      // would log a 404 for nothing.
      if (signsInThroughSupabase()) return false;
      const response = await fetch('/api/setup');
      if (!response.ok) return false;
      const body = (await response.json()) as { needed?: boolean };
      return body.needed === true;
    },
  });
}
