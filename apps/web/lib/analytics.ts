import { isPublicPath } from './site';

/**
 * Rules for measuring visits to the public pages of the hosted product.
 *
 * Two tools, two different bargains:
 *
 * - Vercel Web Analytics sets no cookies and stores no personal data, so it
 *   runs without asking. It still only counts the public pages.
 * - Google Analytics sets cookies, so it loads only after the visitor says
 *   yes, and the answer is remembered in this browser.
 *
 * Neither ever runs inside the app (`/w`), on sign-in or invitation pages, in
 * the installed app, or on a self-hosted install. Query strings and fragments
 * are cut from every address before it is sent: they can carry an invitation
 * token, an email address or a search.
 */

/** Only the pages in `PUBLIC_PAGES`. */
export function isMeasuredPath(pathname: string): boolean {
  return isPublicPath(pathname);
}

/** `https://x/pricing?plan=pro#faq` → `https://x/pricing`. Unparseable input is dropped. */
export function stripUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return null;
  }
}

/** A GA4 measurement ID (`G-` and letters or digits), or `null` for anything else. */
export function measurementId(value: string | undefined): string | null {
  const id = value?.trim();
  return id && /^G-[A-Z0-9]{4,20}$/.test(id) ? id : null;
}

export type Consent = 'granted' | 'denied';

export const CONSENT_KEY = 'stoop.analytics-consent';

/** The event the footer's "Cookie settings" link fires to reopen the banner. */
export const COOKIE_SETTINGS_EVENT = 'stoop:cookie-settings';

/** The remembered answer, or `null` if the visitor has not answered (or storage is blocked). */
export function readConsent(storage: Pick<Storage, 'getItem'> | undefined): Consent | null {
  try {
    const value = storage?.getItem(CONSENT_KEY);
    return value === 'granted' || value === 'denied' ? value : null;
  } catch {
    return null;
  }
}

export function writeConsent(storage: Pick<Storage, 'setItem'> | undefined, consent: Consent) {
  try {
    storage?.setItem(CONSENT_KEY, consent);
  } catch {
    // Private mode or blocked storage: the answer lasts for this page only.
  }
}
