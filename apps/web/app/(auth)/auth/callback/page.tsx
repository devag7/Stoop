'use client';

import { authErrorMessage, whenAuthReady } from '@/lib/auth-client';
import { safeNextPath } from '@/lib/auth/next-path';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';

/**
 * Where the sign-in server sends people back to: the confirmation link in a
 * sign-up email, and the return from GitHub or Google.
 *
 * The exchange itself happens in the browser, by supabase-js, when the client
 * starts on this page: it finds `?code=` in the address and trades it, with
 * the verifier it kept in a cookie when the flow began, for a session. This
 * page waits for that and then goes where the person was headed.
 *
 * In the browser on purpose: a server-side exchange would have to reach the
 * sign-in server from the Next process, whose own public address may sit
 * behind a certificate it does not trust.
 */
export default function AuthCallbackPage() {
  return (
    <Suspense fallback={null}>
      <Callback />
    </Suspense>
  );
}

type State = { kind: 'working' } | { kind: 'confirmed' } | { kind: 'failed'; message: string };

function Callback() {
  const params = useSearchParams();
  const next = safeNextPath(params.get('next'));
  const [state, setState] = useState<State>({ kind: 'working' });

  useEffect(() => {
    // GoTrue reports a failed link in the query, or after the `#`.
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const code = params.get('error_code') ?? fragment.get('error_code');
    const failed = code || params.get('error') || fragment.get('error');
    if (failed) {
      const description =
        params.get('error_description') ?? fragment.get('error_description') ?? undefined;
      setState({
        kind: 'failed',
        message: authErrorMessage({ code: code ?? undefined, message: description }),
      });
      return;
    }

    let alive = true;
    whenAuthReady().then((session) => {
      if (!alive) return;
      // A full load, as after any sign-in: see the sign-in page.
      if (session) window.location.assign(next);
      // No session from a confirmation link means it was opened in another
      // browser than the one that signed up, which holds the other half of the
      // exchange. The address is confirmed all the same.
      else setState({ kind: 'confirmed' });
    });
    return () => {
      alive = false;
    };
  }, [params, next]);

  if (state.kind === 'working') {
    return (
      <div className="flex flex-col gap-2" aria-live="polite">
        <h1 className="font-bold text-3xl text-primary tracking-tight">Signing you in…</h1>
        <p className="text-secondary text-sm">One moment.</p>
      </div>
    );
  }

  if (state.kind === 'confirmed') {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="font-bold text-3xl text-primary tracking-tight">You're confirmed</h1>
        <p className="text-secondary text-sm leading-body">
          Your email address is confirmed. Sign in to continue.
        </p>
        <Link
          href={`/sign-in?next=${encodeURIComponent(next)}`}
          className="font-medium text-link text-sm hover:underline"
        >
          Sign in
        </Link>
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
        {state.message}
      </p>
      <Link href="/sign-in" className="font-medium text-link text-sm hover:underline">
        Back to sign in
      </Link>
    </div>
  );
}
