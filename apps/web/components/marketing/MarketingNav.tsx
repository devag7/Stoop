import { Wordmark } from '@/components/shell/Mark';
import Link from 'next/link';
import { NavActions } from './NavActions';

const LINKS = [
  { href: '/#features', label: 'Features' },
  { href: '/pricing', label: 'Pricing' },
  { href: '/slack-alternative', label: 'Stoop vs Slack' },
  { href: '/self-host', label: 'Self-host' },
];

export function MarketingNav() {
  return (
    <header className="sticky top-0 z-40 border-border-subtle border-b bg-canvas/85 pt-[env(safe-area-inset-top)] backdrop-blur-md">
      <nav
        aria-label="Main"
        className="mx-auto flex h-16 max-w-6xl items-center gap-6 px-4 sm:px-6"
      >
        <Link aria-label="Stoop home" href="/">
          <Wordmark />
        </Link>
        <ul className="hidden items-center gap-1 md:flex">
          {LINKS.map((link) => (
            <li key={link.href}>
              <Link
                className="rounded-md px-3 py-2 font-medium text-secondary text-sm transition-colors hover:text-primary"
                href={link.href}
              >
                {link.label}
              </Link>
            </li>
          ))}
        </ul>
        <span className="flex-1" />
        <div className="flex items-center gap-2">
          <NavActions />
        </div>
      </nav>
    </header>
  );
}
