'use client';

import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/TextField';
import { authErrorMessage, signUp } from '@/lib/auth-client';
import Link from 'next/link';
import { type FormEvent, useState } from 'react';

/** Mirrors the server's minimum. Enforced there too — this is only feedback. */
const MIN_PASSWORD = 12;

export default function SignUpPage() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  // Only after the field has been touched — telling someone their empty
  // password is too short before they have typed anything is just noise.
  const passwordTooShort = password.length > 0 && password.length < MIN_PASSWORD;

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (passwordTooShort) return;

    setBusy(true);
    setError('');

    const result = await signUp.email({ name, email, password });

    if (result.error) {
      setError(authErrorMessage(result.error));
      setBusy(false);
      return;
    }

    // Verification is required before a session is issued, so there is nowhere
    // to navigate yet. Say so plainly rather than dropping the user on a
    // sign-in page that will reject them.
    setDone(true);
    setBusy(false);
  }

  if (done) {
    return (
      <div className="flex flex-col gap-4 rounded-xl border border-border-subtle bg-surface p-6 shadow-sm">
        <h1 className="font-display font-semibold text-primary text-xl tracking-tight">
          Check your email
        </h1>
        <p className="text-secondary text-sm leading-body">
          We sent a confirmation link to <span className="text-primary">{email}</span>. Open it to
          finish setting up your account.
        </p>
        <p className="text-sm text-tertiary leading-body">
          Nothing arriving? On a fresh self-hosted install, email is only sent once{' '}
          <code className="rounded bg-subtle px-1 py-0.5 font-mono text-xs">SMTP_URL</code> is set.
          Until then, verify the account directly in the database.
        </p>
        <Link href="/sign-in" className="font-medium text-link text-sm hover:underline">
          Back to sign in
        </Link>
      </div>
    );
  }

  return (
    <form
      onSubmit={onSubmit}
      className="flex flex-col gap-5 rounded-xl border border-border-subtle bg-surface p-6 shadow-sm"
      noValidate
    >
      <div className="flex flex-col gap-1">
        <h1 className="font-display font-semibold text-primary text-xl tracking-tight">
          Create your account
        </h1>
        <p className="text-secondary text-sm">This is your instance. Nothing leaves it.</p>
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
        error={passwordTooShort ? `At least ${MIN_PASSWORD} characters.` : undefined}
        hint={`At least ${MIN_PASSWORD} characters.`}
      />

      <Button type="submit" loading={busy} disabled={passwordTooShort} className="w-full">
        Create account
      </Button>

      <p className="text-center text-secondary text-sm">
        Already have an account?{' '}
        <Link href="/sign-in" className="font-medium text-link hover:underline">
          Sign in
        </Link>
      </p>
    </form>
  );
}
