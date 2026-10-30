'use client';

import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/TextField';
import { authErrorMessage, setPassword, useAuthSession } from '@/lib/auth-client';
import { isRecoverySession } from '@/lib/auth/recovery';
import Link from 'next/link';
import { type FormEvent, useState } from 'react';

/** Mirrors the server's minimum. Enforced there too; this is only feedback. */
const MIN_PASSWORD = 12;

/**
 * Choosing a new password, after a reset link.
 *
 * The link signs the person in (`/auth/callback`, flow `recovery`) and sends
 * them here. Only that kind of session gets the form: see `isRecoverySession`.
 * Setting the password keeps this session and ends every other one.
 */
export default function ResetPasswordPage() {
  const { session, ready } = useAuthSession();
  const [password, setValue] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (password.length < MIN_PASSWORD) {
      setError(`Passwords need to be at least ${MIN_PASSWORD} characters.`);
      return;
    }
    setBusy(true);
    setError('');
    const result = await setPassword(password);
    if (result.error) {
      setBusy(false);
      setError(authErrorMessage(result.error));
      return;
    }
    setDone(true);
    // A full load into the app, as after any sign-in.
    window.location.assign('/w');
  }

  if (!ready) {
    return (
      <div className="flex flex-col gap-2" aria-live="polite">
        <h1 className="font-bold text-3xl text-primary tracking-tight">Checking your link…</h1>
      </div>
    );
  }

  if (done) {
    return (
      <div className="flex flex-col gap-2" aria-live="polite">
        <h1 className="font-bold text-3xl text-primary tracking-tight">Password changed</h1>
        <p className="text-secondary text-sm">Taking you to Stoop…</p>
      </div>
    );
  }

  if (!session || !isRecoverySession(session.access_token)) {
    // Signed in some other way: the password is changed in Profile, which
    // asks for the current one first.
    const signedIn = Boolean(session);
    return (
      <div className="flex flex-col gap-4">
        <h1 className="font-bold text-3xl text-primary tracking-tight">
          {signedIn ? 'Change it in your profile' : 'This link has run out'}
        </h1>
        <p className="text-secondary text-sm leading-body">
          {signedIn
            ? 'You’re signed in, so change your password from your profile, which asks for your current one first.'
            : 'The reset link has expired, or was opened in another browser than the one you asked from.'}
        </p>
        <Link
          href={signedIn ? '/w' : '/forgot-password'}
          className="font-medium text-link text-sm hover:underline"
        >
          {signedIn ? 'Open Stoop' : 'Send a new link'}
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-5" noValidate>
      <div className="flex flex-col gap-1">
        <h1 className="font-bold text-3xl text-primary tracking-tight">Choose a new password</h1>
        <p className="text-secondary text-sm">
          For <span className="text-primary">{session.user.email}</span>. Other devices will be
          signed out.
        </p>
      </div>

      <TextField
        label="New password"
        type="password"
        name="new-password"
        autoComplete="new-password"
        required
        minLength={MIN_PASSWORD}
        value={password}
        onChange={(e) => {
          setValue(e.target.value);
          setError('');
        }}
        hint={`At least ${MIN_PASSWORD} characters.`}
        {...(error ? { error } : {})}
      />

      <Button type="submit" loading={busy} className="w-full">
        Set new password
      </Button>
    </form>
  );
}
