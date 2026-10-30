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

export interface SmtpOptions {
  host: string;
  /** 587 by default; 465 is implicit TLS, anything else upgrades with STARTTLS. */
  port?: number;
  user?: string;
  password?: string;
  from: string;
}

export function createSmtpMailer(options: SmtpOptions): Mailer {
  const port = options.port ?? 587;
  const transport = nodemailer.createTransport({
    host: options.host,
    port,
    secure: port === 465,
    ...(options.user ? { auth: { user: options.user, pass: options.password ?? '' } } : {}),
    // Someone is waiting on the other end: the invite screen holds its answer
    // until the email has gone. nodemailer's own defaults allow minutes.
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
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
 * The same settings drive GoTrue's own mail on a self-hosted install
 * (`infra/docker-compose.yml` hands them to it), so one SMTP account sends
 * both the sign-in emails and Stoop's. Resend over SMTP is `smtp.resend.com`,
 * port 465, user `resend`, the API key as the password; `RESEND_API_KEY` is
 * for the hosted app, which sends through Resend's HTTP API.
 *
 * Production with nothing configured is an error, not a silent console: an
 * invitation that only reached a log would look sent to the person who sent it.
 */
/**
 * `"Name" <address>`, quoted so a name with a comma (`Acme, Inc`) is not read
 * as two addresses. Quotes and backslashes in the name are dropped.
 */
export function fromHeader(name: string, address: string): string {
  return `"${name.replace(/["\\]/g, '')}" <${address}>`;
}

export function mailerFromEnv(env: Record<string, string | undefined>): Mailer {
  const address = env.MAIL_FROM_ADDRESS;
  const from = address ? fromHeader(env.MAIL_FROM_NAME || 'Stoop', address) : undefined;
  if (env.RESEND_API_KEY) {
    if (!from) throw new MailError('MAIL_FROM_ADDRESS is required with RESEND_API_KEY.');
    return createResendMailer({ apiKey: env.RESEND_API_KEY, from });
  }
  if (env.SMTP_HOST) {
    if (!from) throw new MailError('MAIL_FROM_ADDRESS is required with SMTP_HOST.');
    const port = env.SMTP_PORT ? Number(env.SMTP_PORT) : undefined;
    if (port !== undefined && !(Number.isInteger(port) && port > 0 && port < 65536)) {
      throw new MailError('SMTP_PORT must be a port number.');
    }
    return createSmtpMailer({
      host: env.SMTP_HOST,
      ...(port ? { port } : {}),
      ...(env.SMTP_USER ? { user: env.SMTP_USER } : {}),
      ...(env.SMTP_PASSWORD ? { password: env.SMTP_PASSWORD } : {}),
      from,
    });
  }
  if (env.NODE_ENV === 'production') {
    throw new MailError(
      'No mail service: set SMTP_HOST or RESEND_API_KEY, with MAIL_FROM_ADDRESS.',
    );
  }
  return createConsoleMailer();
}
