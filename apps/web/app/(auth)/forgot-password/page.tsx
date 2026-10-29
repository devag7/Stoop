'use client';

import { CheckEmail } from '@/components/auth/CheckEmail';
import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/TextField';
import { authErrorMessage, requestPasswordReset, useSignInOptions } from '@/lib/auth-client';
import Link from 'next/link';
import { type FormEvent, useState } from 'react';

/**
 * Asking for a password-reset link.
 *
 * The answer is the same whether or not the address has an account, so this
 * page cannot be used to find out who is registered. On an install with no
 * email there is nothing to send, and the page says who can help instead.
 */
export default function ForgotPasswordPage() {
  const options = useSignInOptions();
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!email.trim()) return;
    setBusy(true);
    setError('');
    const result = await requestPasswordReset(email.trim());
    setBusy(false);
    if (result.error) {
      setError(authErrorMessage(result.error));
      return;
    }
    setSent(true);
  }

  if (sent) {
    return (
      <CheckEmail
        email={email.trim()}
        purpose={{ what: 'a link to reset your password', to: 'choose a new one' }}
        note="It only arrives if this address has an account. Nothing there? Check your spam folder. The link works for an hour, in this browser."
      />
    );
  }

  if (options.data && !options.data.email) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="font-bold text-3xl text-primary tracking-tight">Reset your password</h1>
        <p className="text-secondary text-sm leading-body">
          This install doesn’t send email, so it can’t send you a reset link. Ask the person who
          runs it to reset your password. The steps are in SETUP.md, under “I forgot my password”.
        </p>
        <Link href="/sign-in" className="font-medium text-link text-sm hover:underline">
          Back to sign in
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-5" noValidate>
      <div className="flex flex-col gap-1">
        <h1 className="font-bold text-3xl text-primary tracking-tight">Reset your password</h1>
        <p className="text-secondary text-sm">
          Enter your email and we’ll send you a link to choose a new one.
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
        label="Email"
        type="email"
        name="email"
        autoComplete="email"
        required
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        placeholder="you@example.com"
      />

      <Button type="submit" loading={busy} disabled={!email.trim()} className="w-full">
        Send reset link
      </Button>

      <Link href="/sign-in" className="text-center font-medium text-link text-sm hover:underline">
        Back to sign in
      </Link>
    </form>
  );
}
