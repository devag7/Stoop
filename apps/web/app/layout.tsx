import { THEME_BOOTSTRAP_SCRIPT } from '@/components/ui/ThemeToggle';
import type { Metadata } from 'next';
import { IBM_Plex_Mono, Lato } from 'next/font/google';
import type { ReactNode } from 'react';
import { Providers } from './providers';
import './globals.css';

/*
 * Fetched from Google once, at build time, and served from this origin. The previous
 * `<link>` to fonts.googleapis.com blocked first paint on a third-party round trip and
 * told Google about every visitor to a self-hosted install. The variables feed
 * `--sw-font-sans` / `--sw-font-mono` in the UI package's tokens.
 */
const lato = Lato({
  subsets: ['latin'],
  weight: ['400', '700', '900'],
  display: 'swap',
  variable: '--font-lato',
});
const plexMono = IBM_Plex_Mono({
  subsets: ['latin'],
  weight: ['400', '500'],
  display: 'swap',
  variable: '--font-plex-mono',
});

export const metadata: Metadata = {
  title: {
    default: 'SprintWire',
    template: '%s · SprintWire',
  },
  description:
    'Open-source team chat — channels, threads, huddles and docs, with an assistant Claude can operate over MCP.',
};

/*
 * No `themeColor` export: it would mean writing a hex literal here, duplicating
 * a value that lives in `tokens.css` and drifting the first time the palette
 * moves. The browser chrome falls back to the page background, which is the
 * token.
 */

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${lato.variable} ${plexMono.variable}`} suppressHydrationWarning>
      <head>
        {/*
          Stamps `data-theme` before the first paint. `dangerouslySetInnerHTML`
          is the documented way to inline a blocking script in the App Router;
          the content is a constant defined in our own source, never user input.
        */}
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: constant, first-paint theme stamp */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP_SCRIPT }} />
      </head>
      <body className="min-h-dvh bg-canvas text-primary antialiased">
        {/*
          No chrome here. A workspace route renders the full-height application
          shell, which owns its own sidebar and header; a global bar above it
          would push the sidebar down by its height and leave the product with
          two stacked headers. The routes outside a workspace — the signpost at
          `/`, the pickers, the auth screens — carry whatever chrome they need.
        */}
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
