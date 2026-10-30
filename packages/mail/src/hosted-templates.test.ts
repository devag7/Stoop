import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * The sign-in emails a hosted install pastes into Supabase
 * (`infra/supabase/templates/`, steps in `docs/deploy/hosted.md`).
 *
 * Self-host sends the same messages through GoTrue's own plain templates.
 * These are only the dress: every link is Supabase's own `{{ .ConfirmationURL }}`,
 * which goes through `/auth/v1/verify` to `/auth/callback?flow=…` exactly as
 * the self-hosted path the e2e suite exercises, so they add no new link shape
 * to get wrong.
 */

const DIR = fileURLToPath(new URL('../../../infra/supabase/templates/', import.meta.url));
const TEMPLATES = readdirSync(DIR).filter((name) => name.endsWith('.html'));

describe('the hosted sign-in email templates', () => {
  it('cover every email Supabase sends', () => {
    expect(TEMPLATES.sort()).toEqual([
      'change-email.html',
      'confirm-signup.html',
      'invite.html',
      'magic-link.html',
      'reset-password.html',
    ]);
  });

  for (const name of TEMPLATES) {
    const html = readFileSync(`${DIR}${name}`, 'utf8');

    it(`${name}: one link, Supabase's own, on the button`, () => {
      expect(html.match(/\{\{ \.ConfirmationURL \}\}/g)).toHaveLength(1);
      expect(html).toContain('href="{{ .ConfirmationURL }}"');
      // Nothing else is linked: no tracking, no second destination.
      expect(html.match(/href=/g)).toHaveLength(1);
    });

    it(`${name}: style attributes stay whole`, () => {
      // A double quote inside style="…" ends it early; the invitation email
      // rendered in Times for that reason until Oct 29.
      for (const [, style] of html.matchAll(/style="([^"]*)"/g)) {
        expect(style).not.toMatch(/[,:]$/);
      }
      expect(html).toMatch(/<body style="[^"]*sans-serif;color:#1f1a17"/);
    });

    it(`${name}: only the variables Supabase fills in`, () => {
      const used = [...html.matchAll(/\{\{\s*\.(\w+)\s*\}\}/g)].map((match) => match[1]);
      for (const variable of used) {
        expect(['ConfirmationURL', 'Email', 'NewEmail', 'SiteURL']).toContain(variable);
      }
    });
  }
});
