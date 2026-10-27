import { THEME_BOOTSTRAP_SCRIPT } from '@/components/ui/ThemeToggle';
import { GeistMono } from 'geist/font/mono';
import { GeistSans } from 'geist/font/sans';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Providers } from './providers';
import '@fontsource-variable/bricolage-grotesque/wght.css';
import './globals.css';

/*
 * Geist, self-hosted from the `geist` package through `next/font/local`: no
 * request to a font CDN at build time or at run time, so an offline build works
 * and a self-hosted install tells nobody who visits it. It is a variable font,
 * so every weight the design uses exists. The variables feed `--stp-font-sans`
 * and `--stp-font-mono` in the UI package's tokens.
 *
 * Bricolage Grotesque, the brand face, comes from Fontsource as plain
 * @font-face rules: the browser fetches it only on a page that sets text in it
 * (the wordmark, the landing page), never on a chat screen.
 */

export const metadata: Metadata = {
  title: {
    default: 'Stoop',
    template: '%s · Stoop',
  },
  description:
    'Open-source team chat: channels, threads, huddles and docs, with an assistant Claude can operate over MCP.',
};

/*
 * No `themeColor` export: it would mean writing a hex literal here, duplicating
 * a value that lives in `tokens.css` and drifting the first time the palette
 * moves. The browser chrome falls back to the page background, which is the
 * token.
 */

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      className={`${GeistSans.variable} ${GeistMono.variable}`}
      suppressHydrationWarning
    >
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
