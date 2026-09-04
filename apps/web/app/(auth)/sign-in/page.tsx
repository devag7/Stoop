'use client';

import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/TextField';
import { authErrorMessage, signIn } from '@/lib/auth-client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { type FormEvent, Suspense, useState } from 'react';

export default function SignInPage() {
  return (
    <Suspense fallback={null}>
      <SignInForm />
    </Suspense>
  );
}

function SignInForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // Where the user was headed before being bounced here. Rejected unless it is
  // a same-site path — an open redirect on a sign-in page is how credentials
  // end up posted to somebody else's server.
  const rawNext = params.get('next');
  const isSameSitePath = rawNext?.startsWith('/') && !rawNext.startsWith('//');
  const next = isSameSitePath ? (rawNext as string) : '/w';

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');

    const result = await signIn.email({ email, password });

    if (result.error) {
      setError(authErrorMessage(result.error));
      setBusy(false);
      return;
    }

    // Refresh first, then navigate. The other order is a race.
    //
    // `router.refresh()` re-fetches the *current* route's server payload, and
    // firing it in the same tick as a pending `push` can land after it and put
    // the router back where it started — the user is left on the sign-in form
    // having entered correct credentials, with no error to explain it. It
    // happens perhaps one time in six, which is why it read as a flaky test for
    // three phases rather than as the bug it is.
    //
    // The refresh is not optional: the session cookie is set by the response to
    // the request above, and the cached server render of this tree was made
    // without it. Invalidating that and then navigating gets both.
    router.refresh();
    router.push(next);
  }

  return (
    <form
      onSubmit={onSubmit}
      className="flex flex-col gap-5 rounded-xl border border-border-subtle bg-surface p-6 shadow-sm"
      noValidate
    >
      <div className="flex flex-col gap-1">
        <h1 className="font-display font-semibold text-primary text-xl tracking-tight">Sign in</h1>
        <p className="text-secondary text-sm">Welcome back.</p>
      </div>

      {error ? (
        <p
          className="rounded-md border border-danger-border bg-danger-bg px-3 py-2 text-danger text-sm"
          role="alert"
        >
          {error}
        </p>
      ) : null}

      <TextField
        label="Email"
        type="email"
        name="email"
        autoComplete="email"
        required
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        placeholder="you@example.com"
      />

      <TextField
        label="Password"
        type="password"
        name="password"
        autoComplete="current-password"
        required
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />

      <Button type="submit" loading={busy} className="w-full">
        Sign in
      </Button>

      <p className="text-center text-secondary text-sm">
        No account?{' '}
        <Link href="/sign-up" className="font-medium text-link hover:underline">
          Create one
        </Link>
      </p>
    </form>
  );
}
