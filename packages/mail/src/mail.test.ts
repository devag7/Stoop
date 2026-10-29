import { describe, expect, it } from 'vitest';

import { createConsoleMailer, createResendMailer, fromHeader, mailerFromEnv } from './mailer.js';
import { escapeHtml, invitationEmail } from './templates.js';

describe('Resend', () => {
  it('posts the email with the key, the sender and an idempotency key', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const mailer = createResendMailer({
      apiKey: 're_test',
      from: 'Stoop <stoop@devshipit.com>',
      fetch: async (url, init) => {
        calls.push({ url: String(url), init });
        return new Response('{"id":"e1"}');
      },
    });
    await mailer.send({
      to: 'ada@example.com',
      subject: 'Hi',
      html: '<p>Hi</p>',
      text: 'Hi',
      idempotencyKey: 'inv-1',
    });
    const [call] = calls;
    expect(call?.url).toBe('https://api.resend.com/emails');
    const headers = new Headers(call?.init?.headers);
    expect(headers.get('authorization')).toBe('Bearer re_test');
    expect(headers.get('idempotency-key')).toBe('inv-1');
    expect(JSON.parse(String(call?.init?.body))).toEqual({
      from: 'Stoop <stoop@devshipit.com>',
      to: ['ada@example.com'],
      subject: 'Hi',
      html: '<p>Hi</p>',
      text: 'Hi',
    });
  });

  it('reports a refusal with Resend’s reason', async () => {
    const mailer = createResendMailer({
      apiKey: 're_test',
      from: 'x@devshipit.com',
      fetch: async () => new Response('{"message":"domain not verified"}', { status: 403 }),
    });
    await expect(mailer.send({ to: 'a@b.c', subject: 's', html: 'h', text: 't' })).rejects.toThrow(
      /403.*domain not verified/,
    );
  });
});

describe('the sender', () => {
  it('quotes the name, so a comma in it is not a second address', () => {
    expect(fromHeader('Acme, Inc', 'chat@acme.test')).toBe('"Acme, Inc" <chat@acme.test>');
    expect(fromHeader('Say "hi" \\o/', 'a@b.c')).toBe('"Say hi o/" <a@b.c>');
  });
});

describe('choosing a mailer', () => {
  it('prefers Resend, then SMTP, and needs a sender for either', () => {
    expect(
      mailerFromEnv({ RESEND_API_KEY: 'k', SMTP_HOST: 'x', MAIL_FROM_ADDRESS: 'a@b.c' }).kind,
    ).toBe('resend');
    expect(
      mailerFromEnv({ SMTP_HOST: 'localhost', SMTP_PORT: '1025', MAIL_FROM_ADDRESS: 'a@b.c' }).kind,
    ).toBe('smtp');
    expect(() => mailerFromEnv({ RESEND_API_KEY: 'k' })).toThrow(/MAIL_FROM_ADDRESS/);
    expect(() =>
      mailerFromEnv({ SMTP_HOST: 'x', MAIL_FROM_ADDRESS: 'a@b.c', SMTP_PORT: 'no' }),
    ).toThrow(/SMTP_PORT/);
  });

  it('prints to the console in development, and refuses to pretend in production', () => {
    expect(mailerFromEnv({ NODE_ENV: 'development' }).kind).toBe('console');
    expect(() => mailerFromEnv({ NODE_ENV: 'production' })).toThrow(/No mail service/);
  });

  it('prints the whole text part, link included', async () => {
    const lines: string[] = [];
    await createConsoleMailer((l) => lines.push(l)).send({
      to: 'a@b.c',
      subject: 'S',
      html: '',
      text: 'open https://x.test/i/1',
    });
    expect(lines.join('')).toContain('https://x.test/i/1');
  });
});

describe('the invitation email', () => {
  const base = {
    product: 'Stoop',
    inviterName: 'Dev',
    workspaceName: 'Acme',
    acceptUrl: 'https://stoop.devshipit.com/invite/ws/tok',
    expiresInDays: 7,
  };

  it('keeps every style attribute whole', () => {
    // A double quote inside style="…" ends the attribute: the font list and
    // the colour after it were dropped, and the email rendered in Times.
    const mail = invitationEmail(base);
    for (const [, style] of mail.html.matchAll(/style="([^"]*)"/g)) {
      expect(style).not.toMatch(/[,:]$/);
    }
    expect(mail.html).toMatch(/<body style="[^"]*sans-serif;color:#1f1a17"/);
  });

  it('says who invited whom, links to the invitation, and has a text part', () => {
    const mail = invitationEmail(base);
    expect(mail.subject).toBe('Dev invited you to Acme');
    expect(mail.html).toContain('href="https://stoop.devshipit.com/invite/ws/tok"');
    expect(mail.text).toContain('https://stoop.devshipit.com/invite/ws/tok');
    expect(mail.text).toContain('7 days');
  });

  it('escapes names people chose, so a workspace name cannot become markup', () => {
    const mail = invitationEmail({ ...base, workspaceName: '<img src=x onerror=alert(1)>' });
    expect(mail.html).not.toContain('<img');
    expect(mail.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('refuses a link that is not http(s)', () => {
    expect(() => invitationEmail({ ...base, acceptUrl: 'javascript:alert(1)' })).toThrow(
      /javascript/,
    );
  });

  it('escapes every special character', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;',
    );
  });
});
