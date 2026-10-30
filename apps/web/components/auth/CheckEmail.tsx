import Link from 'next/link';

/**
 * "Check your email", after anything that sends the sign-in server's mail:
 * sign-up, a sign-in link, a password reset. One component so the three say
 * the same thing about spam folders and how long a link lasts (an hour:
 * `GOTRUE_MAILER_OTP_EXP` in `infra/auth/entrypoint.sh`).
 */
export function CheckEmail({
  email,
  purpose,
  note,
}: {
  email: string;
  /** Finishes "We sent … to {email}. Open it to …". */
  purpose: { what: string; to: string };
  /** Shown instead of the usual reminder, when the answer may not be "sent". */
  note?: string;
}) {
  return (
    <div className="flex flex-col gap-4">
      <h1 className="font-bold text-3xl text-primary tracking-tight">Check your email</h1>
      <p className="text-secondary text-sm leading-body">
        We sent {purpose.what} to <span className="text-primary">{email}</span>. Open it to{' '}
        {purpose.to}.
      </p>
      <p className="text-sm text-tertiary leading-body">
        {note ?? 'Nothing arriving? Check your spam folder. The link works for an hour.'}
      </p>
      <Link href="/sign-in" className="font-medium text-link text-sm hover:underline">
        Back to sign in
      </Link>
    </div>
  );
}
