'use client';

import { Button } from '@/components/ui/Button';
import { PageSection } from '@/components/ui/Page';
import { TextField } from '@/components/ui/TextField';
import {
  authErrorMessage,
  changeEmail,
  checkPassword,
  hasPassword,
  setPassword,
  useAuthSession,
  useSignInOptions,
} from '@/lib/auth-client';
import { type FormEvent, type ReactNode, useState } from 'react';

/** Mirrors the server's minimum. Enforced there too; this is only feedback. */
const MIN_PASSWORD = 12;

/**
 * How you sign in: your email address and your password, in Profile.
 *
 * Both ask for the current password first (`checkPassword`), so somebody at
 * an unlocked laptop cannot take the account over. An address change waits
 * for a link opened at the old address and one at the new; a password change
 * keeps this session and signs out every other one (GoTrue does both; seen in
 * the Oct 29 spike).
 */
export function AccountSecurity({
  workspaceSlug,
  email,
}: { workspaceSlug: string; email: string }) {
  const { session } = useAuthSession();
  const options = useSignInOptions();
  const withPassword = hasPassword(session);
  const pending = session?.user.new_email;
  const [open, setOpen] = useState<'email' | 'password' | null>(null);
  const [notice, setNotice] = useState<{ row: 'email' | 'password'; text: string } | null>(null);

  const toggle = (row: 'email' | 'password') => {
    setNotice(null);
    setOpen((current) => (current === row ? null : row));
  };

  return (
    <PageSection title="Email and password" description="How you sign in to Stoop.">
      <Row
        label="Email"
        value={email}
        detail={
          pending
            ? `Waiting for you to confirm ${pending}. Open the links we sent to both addresses.`
            : null
        }
        action={
          options.data?.email ? (
            <Button size="sm" variant="secondary" onClick={() => toggle('email')} type="button">
              {open === 'email' ? 'Cancel' : 'Change email'}
            </Button>
          ) : options.data ? (
            <span className="text-tertiary text-xs">
              Changing your address needs this install to send email.
            </span>
          ) : null
        }
      >
        {open === 'email' ? (
          <EmailForm
            current={email}
            withPassword={withPassword}
            next={`/w/${workspaceSlug}/settings/profile`}
            onDone={(text) => {
              setOpen(null);
              setNotice({ row: 'email', text });
            }}
          />
        ) : null}
        {notice?.row === 'email' ? <Notice>{notice.text}</Notice> : null}
      </Row>

      <Row
        label="Password"
        value={withPassword ? '••••••••••••' : 'No password yet'}
        detail={
          withPassword
            ? null
            : 'You sign in with GitHub or Google. Set a password to also sign in with your email.'
        }
        action={
          <Button size="sm" variant="secondary" onClick={() => toggle('password')} type="button">
            {open === 'password' ? 'Cancel' : withPassword ? 'Change password' : 'Set a password'}
          </Button>
        }
      >
        {open === 'password' ? (
          <PasswordForm
            email={email}
            withPassword={withPassword}
            onDone={(text) => {
              setOpen(null);
              setNotice({ row: 'password', text });
            }}
          />
        ) : null}
        {notice?.row === 'password' ? <Notice>{notice.text}</Notice> : null}
      </Row>
    </PageSection>
  );
}

function Row({
  label,
  value,
  detail,
  action,
  children,
}: {
  label: string;
  value: string;
  detail: string | null;
  action: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 border-border-subtle border-b pb-4 last:border-b-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium text-primary text-sm">{label}</p>
          <p className="truncate text-secondary text-sm">{value}</p>
          {detail ? <p className="mt-1 text-tertiary text-xs leading-body">{detail}</p> : null}
        </div>
        {action}
      </div>
      {children}
    </div>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <output className="block rounded-md border border-border-accent bg-accent-subtle px-3 py-2 text-accent-subtle-text text-sm">
      {children}
    </output>
  );
}

function EmailForm({
  current,
  withPassword,
  next,
  onDone,
}: {
  current: string;
  withPassword: boolean;
  next: string;
  onDone: (notice: string) => void;
}) {
  const [address, setAddress] = useState('');
  const [password, setPasswordValue] = useState('');
  const [errors, setErrors] = useState<{ address?: string; password?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const wanted = address.trim().toLowerCase();
    if (!wanted) return setErrors({ address: 'Enter the new address.' });
    if (wanted === current.toLowerCase())
      return setErrors({ address: 'That is already your address.' });
    setBusy(true);
    setErrors({});
    if (withPassword && !(await checkPassword(current, password))) {
      setBusy(false);
      return setErrors({ password: 'That isn’t your current password.' });
    }
    const result = await changeEmail(wanted, next);
    setBusy(false);
    if (result.error) {
      return setErrors({
        form:
          result.error.code === 'email_exists'
            ? 'Another account already uses that address.'
            : authErrorMessage(result.error),
      });
    }
    onDone(
      `Almost done. Open the link we sent to ${current} and the one we sent to ${wanted}. Your address changes once both are opened.`,
    );
  }

  return (
    <form className="flex flex-col gap-3 rounded-lg bg-subtle p-4" noValidate onSubmit={submit}>
      <TextField
        autoComplete="email"
        label="New email"
        onChange={(event) => setAddress(event.target.value)}
        required
        type="email"
        value={address}
        {...(errors.address ? { error: errors.address } : {})}
      />
      {withPassword ? (
        <TextField
          autoComplete="current-password"
          label="Current password"
          onChange={(event) => setPasswordValue(event.target.value)}
          required
          type="password"
          value={password}
          {...(errors.password ? { error: errors.password } : {})}
        />
      ) : null}
      {errors.form ? (
        <p className="text-danger text-sm" role="alert">
          {errors.form}
        </p>
      ) : null}
      <div>
        <Button loading={busy} type="submit">
          Send confirmation
        </Button>
      </div>
    </form>
  );
}

function PasswordForm({
  email,
  withPassword,
  onDone,
}: {
  email: string;
  withPassword: boolean;
  onDone: (notice: string) => void;
}) {
  const [current, setCurrent] = useState('');
  const [fresh, setFresh] = useState('');
  const [errors, setErrors] = useState<{ current?: string; fresh?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (fresh.length < MIN_PASSWORD) {
      return setErrors({ fresh: `Passwords need to be at least ${MIN_PASSWORD} characters.` });
    }
    setBusy(true);
    setErrors({});
    if (withPassword && !(await checkPassword(email, current))) {
      setBusy(false);
      return setErrors({ current: 'That isn’t your current password.' });
    }
    const result = await setPassword(fresh);
    setBusy(false);
    if (result.error) return setErrors({ form: authErrorMessage(result.error) });
    onDone(
      withPassword
        ? 'Password changed. You’re still signed in here, and every other device was signed out.'
        : 'Password set. You can now also sign in with your email and this password.',
    );
  }

  return (
    <form className="flex flex-col gap-3 rounded-lg bg-subtle p-4" noValidate onSubmit={submit}>
      {withPassword ? (
        <TextField
          autoComplete="current-password"
          label="Current password"
          onChange={(event) => setCurrent(event.target.value)}
          required
          type="password"
          value={current}
          {...(errors.current ? { error: errors.current } : {})}
        />
      ) : null}
      <TextField
        autoComplete="new-password"
        hint={`At least ${MIN_PASSWORD} characters.`}
        label="New password"
        minLength={MIN_PASSWORD}
        onChange={(event) => setFresh(event.target.value)}
        required
        type="password"
        value={fresh}
        {...(errors.fresh ? { error: errors.fresh } : {})}
      />
      {errors.form ? (
        <p className="text-danger text-sm" role="alert">
          {errors.form}
        </p>
      ) : null}
      <div>
        <Button loading={busy} type="submit">
          {withPassword ? 'Change password' : 'Set password'}
        </Button>
      </div>
    </form>
  );
}
