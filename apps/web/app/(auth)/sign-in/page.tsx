'use client';

import { CheckEmail } from '@/components/auth/CheckEmail';
import { ProviderButtons } from '@/components/auth/ProviderButtons';
import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/TextField';
import {
  authErrorMessage,
  signIn,
  signUp,
  useAuthSettings,
  useSignInOptions,
} from '@/lib/auth-client';
import { needsConfirmation } from '@/lib/auth/errors';
import { safeNextPath } from '@/lib/auth/next-path';
import { useSetupNeeded } from '@/lib/auth/setup';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { type FormEvent, Suspense, useRef, useState } from 'react';

export default function SignInPage() {
  return (
    <Suspense fallback={null}>
      <SignInForm />
    </Suspense>
  );
}

function SignInForm() {
  const params = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [emailError, setEmailError] = useState('');
  const [linkSent, setLinkSent] = useState(false);
  const [sendingLink, setSendingLink] = useState(false);
  // Set when the password was right but the address was never confirmed: the
  // one failure the person cannot fix by typing something else.
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [resending, setResending] = useState(false);
  const [confirmationSent, setConfirmationSent] = useState(false);
  const emailField = useRef<HTMLInputElement>(null);
  const settings = useAuthSettings();
  const options = useSignInOptions();
  const setupNeeded = useSetupNeeded();

  // Where the user was headed before being bounced here, if it is a page on
  // this site; see `safeNextPath`.
  const rawNext = params.get('next');
  const next = safeNextPath(rawNext);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setUnconfirmed(false);

    const result = await signIn.email({ email, password });

    if (result.error) {
      setError(authErrorMessage(result.error));
      setUnconfirmed(needsConfirmation(result.error));
      setBusy(false);
      return;
    }

    // A real navigation, not a client-side one.
    //
    // Sign-in is the one moment where the client router is the wrong tool. The
    // session cookie has just been written by the call above, and the
    // router's cache still holds whatever the destination returned while signed
    // out — for `/w/anything` that is a redirect back to here. `push` alone
    // replays it; `push` with `refresh` races, and the user is left on this
    // form having entered correct credentials with nothing to explain it;
    // `refresh` then `push` serialises two route loads and still misses on a
    // slow machine. All three were tried, and the last two shipped.
    //
    // A full load costs one page render, once per session, and removes the
    // whole class. `next` is already checked to be a same-site path above, so
    // this cannot be turned into an open redirect.
    window.location.assign(next);
  }

  /** The other way in: a one-time link to the address typed above. */
  async function sendLink() {
    setError('');
    if (!email.trim() || !emailField.current?.checkValidity()) {
      setEmailError('Enter your email address first.');
      emailField.current?.focus();
      return;
    }
    setEmailError('');
    setSendingLink(true);
    const result = await signIn.link({ email: email.trim(), next: rawNext });
    setSendingLink(false);
    if (result.error) {
      setError(authErrorMessage(result.error));
      return;
    }
    setLinkSent(true);
  }

  /** The first confirmation email was lost or its hour ran out: send another. */
  async function resendConfirmation() {
    setResending(true);
    const result = await signUp.resendConfirmation({ email: email.trim(), next: rawNext });
    setResending(false);
    if (result.error) {
      setError(authErrorMessage(result.error));
      setUnconfirmed(false);
      return;
    }
    setConfirmationSent(true);
  }

  if (confirmationSent) {
    return (
      <CheckEmail
        email={email.trim()}
        purpose={{ what: 'a new confirmation link', to: 'finish setting up your account' }}
      />
    );
  }

  if (linkSent) {
    return (
      <CheckEmail
        email={email.trim()}
        purpose={{ what: 'a sign-in link', to: 'sign in' }}
        note="It only arrives if this address has an account. Nothing there? Check your spam folder. The link works for an hour, in this browser."
      />
    );
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-5" noValidate>
      <div className="flex flex-col gap-1">
        <h1 className="font-bold text-3xl text-primary tracking-tight">Sign in</h1>
        <p className="text-secondary text-sm">Welcome back.</p>
      </div>

      {setupNeeded.data ? (
        <p className="rounded-md border border-border-subtle bg-subtle px-3 py-2 text-secondary text-sm leading-body">
          This install has no accounts yet. Create the owner account from the setup link the
          installer printed.
        </p>
      ) : null}

      {error ? (
        <p
          className="rounded-md border border-danger-border bg-danger-bg px-3 py-2 text-danger text-sm"
          role="alert"
        >
          {error}
        </p>
      ) : null}

      {unconfirmed ? (
        <Button
          type="button"
          variant="secondary"
          loading={resending}
          className="w-full"
          onClick={() => void resendConfirmation()}
        >
          Send the confirmation email again
        </Button>
      ) : null}

      <ProviderButtons next={rawNext} onError={setError} />

      <TextField
        ref={emailField}
        label="Email"
        type="email"
        name="email"
        autoComplete="email"
        required
        value={email}
        onChange={(e) => {
          setEmail(e.target.value);
          setEmailError('');
          setUnconfirmed(false);
        }}
        placeholder="you@example.com"
        {...(emailError ? { error: emailError } : {})}
      />

      <div className="flex flex-col gap-1.5">
        <TextField
          label="Password"
          type="password"
          name="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <Link
          href="/forgot-password"
          className="self-end font-medium text-link text-sm hover:underline"
        >
          Forgot password?
        </Link>
      </div>

      <Button type="submit" loading={busy} className="w-full">
        Sign in
      </Button>

      {/* Only where the install sends email: the link has to arrive. */}
      {options.data?.email ? (
        <Button
          type="button"
          variant="secondary"
          loading={sendingLink}
          className="w-full"
          onClick={() => void sendLink()}
        >
          Email me a sign-in link
        </Button>
      ) : null}

      {/* Only where sign-up is open: without email, people join by invitation. */}
      {settings.data?.signUpOpen ? (
        <p className="text-center text-secondary text-sm">
          No account?{' '}
          <Link
            href={rawNext ? `/sign-up?next=${encodeURIComponent(next)}` : '/sign-up'}
            className="font-medium text-link hover:underline"
          >
            Create one
          </Link>
        </p>
      ) : null}
    </form>
  );
}
