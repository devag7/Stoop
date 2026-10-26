'use client';

import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/TextField';
import { authErrorMessage, signIn, useSession } from '@/lib/auth-client';
import { trpc } from '@/lib/trpc';
import Link from 'next/link';
import { type FormEvent, useState } from 'react';

/**
 * Where an invitation link lands.
 *
 * Two people arrive here and they need different things:
 *
 *  - **Somebody already signed in.** One button. The API checks that the link
 *    was issued to this account's email, and a mismatch says so plainly —
 *    somebody signed in as a personal address opening a work invite is the
 *    common way that goes wrong.
 *  - **Somebody new.** A name and a password. The invitation is proof the
 *    inviting admin vouched for this address, so the account is created already
 *    verified and joined in one request — there is no mail server on a stock
 *    install to send a verification link, and without this a new person could
 *    create an account and never finish signing in.
 */
export function AcceptInvitation({ workspaceId, token }: { workspaceId: string; token: string }) {
  const { data: session, isPending: sessionLoading } = useSession();
  const next = `/invite/${workspaceId}/${token}`;

  if (sessionLoading) {
    return <Card title="Join a workspace" />;
  }

  return session ? (
    <SignedIn email={session.user.email} token={token} workspaceId={workspaceId} />
  ) : (
    <NewAccount next={next} token={token} workspaceId={workspaceId} />
  );
}

function SignedIn({
  workspaceId,
  token,
  email,
}: {
  workspaceId: string;
  token: string;
  email: string;
}) {
  const accept = trpc.invitation.accept.useMutation({
    onSuccess: () => {
      // A full navigation, not a router push: the workspace list and every
      // cached query were loaded for an account that was not a member.
      window.location.assign('/w');
    },
  });

  return (
    <Card title="Join a workspace">
      <p className="text-secondary text-sm leading-body">
        You are signed in as <span className="text-primary">{email}</span>. Accepting adds this
        account to the workspace that invited it.
      </p>
      {accept.error ? (
        <p
          className="rounded-md border border-danger-border bg-danger-bg px-3 py-2 text-danger text-sm"
          role="alert"
        >
          {accept.error.message}
        </p>
      ) : null}
      <Button
        className="w-full"
        loading={accept.isPending}
        onClick={() => accept.mutate({ workspaceId, token })}
        type="button"
      >
        Accept invitation
      </Button>
      <p className="text-tertiary text-xs">
        Invited under a different address? Sign out and open this link again.
      </p>
    </Card>
  );
}

function NewAccount({
  workspaceId,
  token,
  next,
}: {
  workspaceId: string;
  token: string;
  next: string;
}) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const tooShort = password.length > 0 && password.length < 12;

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (tooShort) return;
    setBusy(true);
    setError('');

    const response = await fetch('/api/invitations/redeem', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceId, token, name, email, password }),
    });

    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      setError(body?.error ?? 'That invitation could not be used.');
      setBusy(false);
      return;
    }

    const result = await signIn.email({ email, password });
    if (result.error) {
      setError(authErrorMessage(result.error));
      setBusy(false);
      return;
    }

    window.location.assign('/w');
  }

  return (
    <form className="contents" noValidate onSubmit={onSubmit}>
      <Card title="Join a workspace">
        <p className="text-secondary text-sm leading-body">
          Create your account with the email address this invitation was sent to.
        </p>
        {error ? (
          <p
            className="rounded-md border border-danger-border bg-danger-bg px-3 py-2 text-danger text-sm"
            role="alert"
          >
            {error}
          </p>
        ) : null}
        <TextField
          autoComplete="name"
          label="Name"
          name="name"
          onChange={(event) => setName(event.target.value)}
          required
          value={name}
        />
        <TextField
          autoComplete="email"
          label="Email"
          name="email"
          onChange={(event) => setEmail(event.target.value)}
          required
          type="email"
          value={email}
        />
        <TextField
          autoComplete="new-password"
          error={tooShort ? 'At least 12 characters.' : undefined}
          hint="At least 12 characters."
          label="Password"
          name="password"
          onChange={(event) => setPassword(event.target.value)}
          required
          type="password"
          value={password}
        />
        <Button className="w-full" disabled={tooShort} loading={busy} type="submit">
          Create account and join
        </Button>
        <p className="text-center text-secondary text-sm">
          Already have an account?{' '}
          <Link
            className="font-medium text-link hover:underline"
            href={`/sign-in?next=${encodeURIComponent(next)}`}
          >
            Sign in
          </Link>
        </p>
      </Card>
    </form>
  );
}

function Card({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-canvas p-6">
      <div className="flex w-full max-w-sm flex-col gap-4 rounded-xl border border-border-subtle bg-surface p-6 shadow-sm">
        <h1 className="font-display font-semibold text-primary text-xl tracking-tight">{title}</h1>
        {children}
      </div>
    </div>
  );
}
