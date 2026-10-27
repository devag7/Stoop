'use client';

import { COOKIE_SETTINGS_EVENT } from '@/lib/analytics';

/** Reopens the analytics consent banner, so a visitor can change their answer. */
export function CookieSettingsLink({ className }: { className?: string }) {
  return (
    <button
      className={className}
      onClick={() => window.dispatchEvent(new Event(COOKIE_SETTINGS_EVENT))}
      type="button"
    >
      Cookie settings
    </button>
  );
}
