'use client';

import { useSession } from '@/lib/auth-client';
import { cn } from '@stoop/ui';
import Link from 'next/link';
import { button } from './button';

/**
 * Sign in and sign up, or the way back into the app.
 *
 * Someone already signed in who lands on the home page is not sent anywhere —
 * they may have come to read the pricing — but the first button they see takes
 * them to their workspaces.
 */
export function NavActions() {
  const { data: session, isPending } = useSession();
  if (isPending) return <span aria-hidden="true" className="h-9 w-44" />;
  if (session) {
    return (
      <Link className={button('primary')} href="/w">
        Open Stoop
      </Link>
    );
  }
  return (
    <>
      <Link className={cn(button('ghost'), 'hidden sm:inline-flex')} href="/sign-in">
        Sign in
      </Link>
      <Link className={button('primary')} href="/sign-up">
        Start free
      </Link>
    </>
  );
}
