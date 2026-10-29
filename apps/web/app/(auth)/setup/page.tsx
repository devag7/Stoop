'use client';

import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/TextField';
import { authErrorMessage, signIn } from '@/lib/auth-client';
import { useSetupNeeded } from '@/lib/auth/setup';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { type FormEvent, Suspense, useState } from 'react';

/** Mirrors the server's minimum. Enforced there too; this is only feedback. */
const MIN_PASSWORD = 12;

/**
 * The first account on a self-hosted install, from the link the installer
 * printed (`/setup?token=…`). It becomes the owner, needs no email, and the
 * link stops working once it exists.
 */
export default function SetupPage() {
  return (
    <Suspense fallback={null}>
      <Setup />
    </Suspense>
  );
}

function Setup() {
  const token = useSearchParams().get('token');
  const needed = useSetupNeeded();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const tooShort = password.length > 0 && password.length < MIN_PASSWORD;

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (tooShort) return;
    setBusy(true);
    setError('');

    const response = await fetch('/api/setup/owner', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, name, email, password }),
    });
    if (response.status === 410) {
      setDone(true);
      return;
    }
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      setError(body?.error ?? 'The account could not be created. Try again.');
      setBusy(false);
      return;
    }

    const result = await signIn.email({ email, password });
    if (result.error) {
      setError(authErrorMessage(result.error));
      setBusy(false);
      return;
    }
    // A full load, as after any sign-in. /w shows "Create your workspace".
    window.location.assign('/w');
  }

  if (needed.isPending) return null;

  if (done || needed.data === false) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="font-bold text-3xl text-primary tracking-tight">Already set up</h1>
        <p className="text-secondary text-sm leading-body">
          This install already has an owner, so the setup link no longer works. Sign in, or ask the
          owner for an invitation.
        </p>
        <Link href="/sign-in" className="font-medium text-link text-sm hover:underline">
          Sign in
        </Link>
      </div>
    );
  }

  if (!token) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="font-bold text-3xl text-primary tracking-tight">Set up Stoop</h1>
        <p className="text-secondary text-sm leading-body">
          The first account is made from the setup link the installer printed. It ends in{' '}
          <code className="rounded bg-subtle px-1 py-0.5 font-mono text-xs">/setup?token=…</code>.
          Lost it? On the server, run:
        </p>
        <pre className="overflow-x-auto rounded-md bg-subtle px-3 py-2 font-mono text-primary text-xs">
          docker compose logs app | grep setup
        </pre>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-5" noValidate>
      <div className="flex flex-col gap-1">
        <h1 className="font-bold text-3xl text-primary tracking-tight">Set up Stoop</h1>
        <p className="text-secondary text-sm">
          Create the owner account. You can invite your team next.
        </p>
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
        label="Name"
        name="name"
        autoComplete="name"
        required
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Ada Lovelace"
      />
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
        autoComplete="new-password"
        required
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        error={tooShort ? `At least ${MIN_PASSWORD} characters.` : undefined}
        hint={`At least ${MIN_PASSWORD} characters.`}
      />

      <Button type="submit" loading={busy} disabled={tooShort} className="w-full">
        Create owner account
      </Button>
    </form>
  );
}
