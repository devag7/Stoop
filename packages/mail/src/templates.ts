/**
 * The emails the app sends, as plain functions returning HTML and text.
 *
 * Every value that came from a person — a name, a workspace title — is escaped
 * before it reaches HTML. A workspace called `<a href=…>` must arrive as text.
 * Inline styles only, because mail clients strip stylesheets; a text part
 * always, because some readers show nothing else.
 */

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Only http(s) links go into a button: anything else would be a script waiting for a click. */
function safeUrl(url: string): string {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`mail: refusing a ${parsed.protocol} link in an email.`);
  }
  return parsed.toString();
}

function layout(
  product: string,
  title: string,
  body: string,
  action?: { label: string; url: string },
) {
  const button = action
    ? `<p style="margin:28px 0"><a href="${escapeHtml(safeUrl(action.url))}" style="background:#B3401F;color:#ffffff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:6px;display:inline-block">${escapeHtml(action.label)}</a></p>`
    : '';
  return `<!doctype html><html><body style="margin:0;padding:32px 16px;background:#faf7f2;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#1f1a17">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" style="max-width:520px;background:#ffffff;border-radius:8px;padding:32px" cellpadding="0" cellspacing="0"><tr><td>
<p style="margin:0 0 24px;font-weight:800;font-size:20px;color:#B3401F">${escapeHtml(product)}</p>
<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3">${escapeHtml(title)}</h1>
${body}${button}
<p style="margin:32px 0 0;font-size:12px;color:#5e5550">If you weren't expecting this, you can ignore it.</p>
</td></tr></table></td></tr></table></body></html>`;
}

export interface InvitationEmailInput {
  product: string;
  inviterName: string;
  workspaceName: string;
  acceptUrl: string;
  /** Shown so the recipient knows the link expires. */
  expiresInDays: number;
}

export function invitationEmail(input: InvitationEmailInput) {
  const title = `${input.inviterName} invited you to ${input.workspaceName}`;
  const html = layout(
    input.product,
    title,
    `<p style="margin:0;font-size:16px;line-height:1.5">Join <strong>${escapeHtml(input.workspaceName)}</strong> on ${escapeHtml(input.product)} to chat with the team. The invitation works for ${input.expiresInDays} days.</p>`,
    { label: 'Join the workspace', url: input.acceptUrl },
  );
  const text = `${title}.\n\nJoin ${input.workspaceName} on ${input.product}:\n${safeUrl(input.acceptUrl)}\n\nThe invitation works for ${input.expiresInDays} days. If you weren't expecting this, you can ignore it.`;
  return { subject: title, html, text };
}
