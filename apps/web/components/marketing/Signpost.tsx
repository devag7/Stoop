'use client';

import { Skeleton } from '@/components/ui/Skeleton';
import { useSession } from '@/lib/auth-client';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/**
 * The root path of a self-hosted install: a signpost, not a destination.
 *
 * Everyone arriving here is either signed in — in which case `/w` decides
 * between one workspace, several, or creating the first — or they are not, and
 * they need the sign-in screen. There is no third audience on somebody's own
 * install, so nobody lands here to be persuaded of anything. The hosted
 * edition shows the landing page at this path instead.
 */
export function Signpost() {
  const router = useRouter();
  const { data: session, isPending } = useSession();

  useEffect(() => {
    if (isPending) return;
    router.replace(session ? '/w' : '/sign-in');
  }, [session, isPending, router]);

  // Briefly visible while the session resolves. Deliberately not a spinner or a
  // marketing hero — either would flash and then vanish.
  return (
    <div className="mx-auto flex w-full max-w-sm flex-col gap-3 px-4 py-24">
      <Skeleton className="h-8 w-40" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-2/3" />
    </div>
  );
}
