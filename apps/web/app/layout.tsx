import { THEME_BOOTSTRAP_SCRIPT, ThemeToggle } from '@/components/ThemeToggle';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Providers } from './providers';
import './globals.css';

export const metadata: Metadata = {
  title: {
    default: 'SprintWire',
    template: '%s · SprintWire',
  },
  description:
    'Self-hosted work platform — tasks, chat and docs as one graph, operable by Claude over MCP.',
};

/*
 * No `themeColor` export: it would mean writing a hex literal here, duplicating
 * a value that lives in `tokens.css` and drifting the first time the palette
 * moves. The browser chrome falls back to the page background, which is the
 * token.
 */

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/*
          Google Fonts. `preconnect` to both hosts before the stylesheet is
          requested — the CSS names a second origin for the font files, and
          discovering that only after the CSS parses costs a round trip on the
          critical path.
        */}
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Archivo:wght@500;600;700&family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans:wght@400;500;600&display=swap"
        />
        {/*
          Stamps `data-theme` before the first paint. `dangerouslySetInnerHTML`
          is the documented way to inline a blocking script in the App Router;
          the content is a constant defined in our own source, never user input.
        */}
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: constant, first-paint theme stamp */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP_SCRIPT }} />
      </head>
      <body className="min-h-dvh bg-canvas text-primary antialiased">
        <Providers>
          <div className="flex min-h-dvh flex-col">
            <header className="sticky top-0 z-50 border-b border-border-subtle bg-surface/95 backdrop-blur">
              <div className="flex h-12 items-center justify-between gap-4 px-4">
                <Link
                  href="/"
                  className="rounded-sm font-display text-base font-semibold tracking-tight text-primary"
                >
                  Sprint<span className="text-accent">Wire</span>
                </Link>
                <ThemeToggle />
              </div>
            </header>

            <main className="min-w-0 flex-1 overflow-x-clip">{children}</main>
          </div>
        </Providers>
      </body>
    </html>
  );
}
