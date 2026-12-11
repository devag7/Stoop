import { CookieSettingsLink } from '@/components/analytics/CookieSettingsLink';
import { Wordmark } from '@/components/shell/Mark';
import { CONTACT_EMAIL } from '@/lib/marketing';
import Link from 'next/link';

const COLUMNS = [
  {
    title: 'Product',
    links: [
      { href: '/#features', label: 'Features' },
      { href: '/pricing', label: 'Pricing' },
      { href: '/slack-alternative', label: 'Stoop vs Slack' },
      { href: '/self-host', label: 'Self-host' },
      { href: '/sign-up', label: 'Start free' },
    ],
  },
  {
    title: 'Company',
    links: [
      { href: '/contact', label: 'Contact' },
      { href: `mailto:${CONTACT_EMAIL}`, label: CONTACT_EMAIL },
    ],
  },
  {
    title: 'Legal',
    links: [
      { href: '/legal/terms', label: 'Terms of service' },
      { href: '/legal/privacy', label: 'Privacy policy' },
      { href: '/legal/refunds', label: 'Cancellation and refunds' },
      { href: '/legal/shipping', label: 'Delivery policy' },
    ],
  },
];

/** `cookieSettings`: show the link that reopens the analytics consent banner. */
export function MarketingFooter({ cookieSettings = false }: { cookieSettings?: boolean }) {
  return (
    <footer className="border-border-subtle border-t bg-canvas pb-[env(safe-area-inset-bottom)]">
      <div className="mx-auto grid max-w-6xl gap-10 px-4 py-14 sm:px-6 md:grid-cols-[1.4fr_repeat(3,1fr)]">
        <div className="flex flex-col gap-3">
          <Wordmark />
          <p className="max-w-xs text-secondary text-sm">
            Open-source team chat. Hosted by us, or by you.
          </p>
        </div>
        {COLUMNS.map((column) => (
          <div className="flex flex-col gap-3" key={column.title}>
            <p className="font-semibold text-primary text-sm">{column.title}</p>
            <ul className="flex flex-col gap-2">
              {column.links.map((link) => (
                <li key={link.href}>
                  <Link
                    className="text-secondary text-sm transition-colors hover:text-primary"
                    href={link.href}
                  >
                    {link.label}
                  </Link>
                </li>
              ))}
              {column.title === 'Legal' && cookieSettings ? (
                <li>
                  <CookieSettingsLink className="text-secondary text-sm transition-colors hover:text-primary" />
                </li>
              ) : null}
            </ul>
          </div>
        ))}
      </div>
      <div className="border-border-subtle border-t">
        <p className="mx-auto max-w-6xl px-4 py-5 text-tertiary text-xs sm:px-6">
          © {new Date().getFullYear()} Stoop. Apache-2.0 licensed. Slack is a trademark of its
          owner; Stoop is not affiliated with it.
        </p>
      </div>
    </footer>
  );
}
