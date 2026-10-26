/**
 * One way to send an email, three ways to deliver it.
 *
 *   - Resend, over its HTTP API — the hosted product. No SDK: one endpoint.
 *   - SMTP — the self-hosted edition, so people can use whatever mail server
 *     they already have (Resend's SMTP works too).
 *   - The console — development only, so a sign-in link is one copy away
 *     without any mail service at all.
 *
 * Sign-up, magic-link and password-reset emails are sent by Supabase Auth
 * itself, through the same Resend account set as its custom SMTP. This package
 * sends what the app sends: invitations, and later notification digests.
 */

import nodemailer from 'nodemailer';

export interface Mail {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  /** Makes a retried send a no-op on providers that support it (Resend does). */
  idempotencyKey?: string;
}

export interface Mailer {
  readonly kind: 'resend' | 'smtp' | 'console';
  send(mail: Mail): Promise<void>;
}

export class MailError extends Error {}

export function createResendMailer(options: {
  apiKey: string;
  from: string;
  fetch?: typeof fetch;
}): Mailer {
  const doFetch = options.fetch ?? fetch;
  return {
    kind: 'resend',
    async send(mail) {
      const response = await doFetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${options.apiKey}`,
          'content-type': 'application/json',
          ...(mail.idempotencyKey ? { 'idempotency-key': mail.idempotencyKey } : {}),
        },
        body: JSON.stringify({
          from: options.from,
          to: [mail.to],
          subject: mail.subject,
          html: mail.html,
          text: mail.text,
          ...(mail.replyTo ? { reply_to: mail.replyTo } : {}),
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        // Resend's error body names the problem (unverified domain, bad address);
        // the API key is never in it.
        const detail = await response.text().catch(() => '');
        throw new MailError(
          `Resend refused the email (${response.status}): ${detail.slice(0, 300)}`,
        );
      }
    },
  };
}

export function createSmtpMailer(options: { url: string; from: string }): Mailer {
  const transport = nodemailer.createTransport(options.url);
  return {
    kind: 'smtp',
    async send(mail) {
      try {
        await transport.sendMail({
          from: options.from,
          to: mail.to,
          subject: mail.subject,
          html: mail.html,
          text: mail.text,
          ...(mail.replyTo ? { replyTo: mail.replyTo } : {}),
        });
      } catch (error) {
        throw new MailError(`The SMTP server refused the email: ${String(error)}`);
      }
    },
  };
}

export function createConsoleMailer(log: (line: string) => void = console.log): Mailer {
  return {
    kind: 'console',
    async send(mail) {
      log(
        `\n— email (not sent: no mail service configured) —\nTo: ${mail.to}\nSubject: ${mail.subject}\n\n${mail.text}\n`,
      );
    },
  };
}

/**
 * Pick the mailer the configuration asks for.
 *
 * Production with nothing configured is an error, not a silent console: an
 * invitation that only reached a log would look sent to the person who sent it.
 */
export function mailerFromEnv(env: Record<string, string | undefined>): Mailer {
  const from = env.MAIL_FROM;
  if (env.RESEND_API_KEY) {
    if (!from) throw new MailError('MAIL_FROM is required with RESEND_API_KEY.');
    return createResendMailer({ apiKey: env.RESEND_API_KEY, from });
  }
  if (env.SMTP_URL) {
    if (!from) throw new MailError('MAIL_FROM is required with SMTP_URL.');
    return createSmtpMailer({ url: env.SMTP_URL, from });
  }
  if (env.NODE_ENV === 'production') {
    throw new MailError('No mail service: set RESEND_API_KEY or SMTP_URL, with MAIL_FROM.');
  }
  return createConsoleMailer();
}
