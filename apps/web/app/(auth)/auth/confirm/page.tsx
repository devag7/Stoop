'use client';

import { authErrorMessage, supabase } from '@/lib/auth-client';
import { safeNextPath } from '@/lib/auth/next-path';
import type { EmailOtpType } from '@supabase/supabase-js';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';

/**
 * Links that carry a one-time token (`?token_hash=…&type=…`) rather than a
 * code: the branded email templates of the hosted service use this shape,
 * because it works in any browser, not only the one that started the flow.
 */
export default function AuthConfirmPage() {
  return (
    <Suspense fallback={null}>
      <Confirm />
    </Suspense>
  );
}

const TYPES: EmailOtpType[] = [
  'signup',
  'invite',
  'magiclink',
  'recovery',
  'email_change',
  'email',
];

function Confirm() {
  const params = useSearchParams();
  const [error, setError] = useState('');

  useEffect(() => {
    const tokenHash = params.get('token_hash');
    const type = params.get('type') as EmailOtpType | null;
    if (!tokenHash || !type || !TYPES.includes(type)) {
      setError('That link is incomplete. Open it again from the email.');
      return;
    }
    const next = safeNextPath(params.get('next'));
    let alive = true;
    supabase()
      .auth.verifyOtp({ token_hash: tokenHash, type })
      .then(({ error: failure }) => {
        if (!alive) return;
        if (failure) setError(authErrorMessage(failure));
        else window.location.assign(next);
      });
    return () => {
      alive = false;
    };
  }, [params]);

  if (!error) {
    return (
      <div className="flex flex-col gap-2" aria-live="polite">
        <h1 className="font-bold text-3xl text-primary tracking-tight">Checking your link…</h1>
        <p className="text-secondary text-sm">One moment.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <h1 className="font-bold text-3xl text-primary tracking-tight">That link didn't work</h1>
      <p
        className="rounded-md border border-danger-border bg-danger-bg px-3 py-2 text-danger text-sm"
        role="alert"
      >
        {error}
      </p>
      <Link href="/sign-in" className="font-medium text-link text-sm hover:underline">
        Back to sign in
      </Link>
    </div>
  );
}
