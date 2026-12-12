'use client';

import { button } from '@/components/marketing/button';
import {
  COOKIE_SETTINGS_EVENT,
  type Consent,
  isMeasuredPath,
  readConsent,
  stripUrl,
  writeConsent,
} from '@/lib/analytics';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';

type Gtag = (...args: unknown[]) => void;
declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: Gtag;
  }
}

/** Loads gtag.js once, with advertising switched off. Nothing is sent until a page view. */
function loadGoogleAnalytics(id: string): Gtag {
  if (window.gtag) return window.gtag;
  window.dataLayer = window.dataLayer ?? [];
  // gtag.js reads `arguments` objects, not arrays, from the data layer, so this
  // has to be a plain function: an arrow function has no `arguments`.
  // biome-ignore lint/complexity/useArrowFunction: see above.
  const gtag = function gtag() {
    // biome-ignore lint/style/noArguments: the documented gtag shape.
    window.dataLayer?.push(arguments);
  } as Gtag;
  window.gtag = gtag;
  gtag('consent', 'default', {
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
    analytics_storage: 'granted',
  });
  gtag('js', new Date());
  gtag('config', id, {
    send_page_view: false,
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
  });
  const script = document.createElement('script');
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`;
  document.head.appendChild(script);
  return gtag;
}

/** Removes Google Analytics cookies after the visitor withdraws consent. */
function clearGoogleCookies() {
  const host = window.location.hostname;
  const domains = ['', host, `.${host}`, `.${host.split('.').slice(-2).join('.')}`];
  for (const part of document.cookie.split(';')) {
    const name = part.split('=')[0]?.trim();
    if (!name || !(name === '_ga' || name.startsWith('_ga_'))) continue;
    for (const domain of domains) {
      document.cookie = `${name}=; Max-Age=0; path=/${domain ? `; domain=${domain}` : ''}`;
    }
  }
}

/** The installed app (home-screen or desktop window) is never measured. */
function isInstalledApp(): boolean {
  return window.matchMedia?.('(display-mode: standalone)').matches ?? false;
}

/**
 * Google Analytics 4 for the public pages, after consent.
 *
 * A first visit shows a small banner. "Allow" loads gtag.js and counts page
 * views from then on; "No thanks" loads nothing. The answer is kept in this
 * browser and can be changed from "Cookie settings" in the footer. Page views
 * carry the path only, never the query string.
 */
export function SiteAnalytics({ measurementId }: { measurementId: string }) {
  const pathname = usePathname();
  // `undefined` until the stored answer has been read on the client.
  const [consent, setConsent] = useState<Consent | null | undefined>(undefined);
  const [bannerOpen, setBannerOpen] = useState(false);

  useEffect(() => {
    if (isInstalledApp()) return;
    const stored = readConsent(window.localStorage);
    setConsent(stored);
    setBannerOpen(stored === null);
    const reopen = () => setBannerOpen(true);
    window.addEventListener(COOKIE_SETTINGS_EVENT, reopen);
    return () => window.removeEventListener(COOKIE_SETTINGS_EVENT, reopen);
  }, []);

  useEffect(() => {
    if (consent !== 'granted' || !isMeasuredPath(pathname)) return;
    const gtag = loadGoogleAnalytics(measurementId);
    gtag('event', 'page_view', {
      page_location: stripUrl(window.location.href) ?? undefined,
      page_path: pathname,
      page_title: document.title,
    });
  }, [consent, pathname, measurementId]);

  const answer = (value: Consent) => {
    writeConsent(window.localStorage, value);
    setConsent(value);
    setBannerOpen(false);
    if (value === 'denied' && window.gtag) {
      window.gtag('consent', 'update', { analytics_storage: 'denied' });
      clearGoogleCookies();
    }
  };

  if (!bannerOpen || !isMeasuredPath(pathname)) return null;
  return (
    <section
      aria-label="Cookie consent"
      className="fixed inset-x-3 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] z-50 flex flex-col gap-4 rounded-2xl border border-border-default bg-surface p-5 shadow-xl sm:inset-x-auto sm:left-6 sm:bottom-[calc(1.5rem+env(safe-area-inset-bottom))] sm:max-w-sm"
    >
      <p className="text-secondary text-sm leading-body">
        Can we count your visit with Google Analytics? It sets cookies, and we use it on these
        public pages only, never inside Stoop.{' '}
        <Link className="font-semibold text-link hover:underline" href="/legal/privacy">
          Privacy policy
        </Link>
      </p>
      <div className="flex gap-2">
        <button className={button('primary')} onClick={() => answer('granted')} type="button">
          Allow
        </button>
        <button className={button('secondary')} onClick={() => answer('denied')} type="button">
          No thanks
        </button>
      </div>
    </section>
  );
}
