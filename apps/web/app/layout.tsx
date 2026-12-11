import { THEME_BOOTSTRAP_SCRIPT } from '@/components/ui/ThemeToggle';
import { authConfigFromEnv } from '@/lib/auth/config';
import { siteUrl } from '@/lib/edition';
import { realtimeConfigFromEnv } from '@/lib/realtime/config';
import { GeistMono } from 'geist/font/mono';
import { GeistSans } from 'geist/font/sans';
import type { Metadata, Viewport } from 'next';
import { connection } from 'next/server';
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

/**
 * Defaults for every page. Only the public pages of the hosted product may be
 * indexed — each opts in through `pageMetadata()` in `lib/site.ts` — so the
 * default here is `noindex`: sign-in, invitations, the app itself and anything
 * on a self-hosted install stay out of search results.
 *
 * `metadataBase` turns the relative link-preview image paths into absolute
 * URLs on the configured address. Without it they pointed at localhost.
 */
export async function generateMetadata(): Promise<Metadata> {
  let metadataBase: URL | null = null;
  try {
    metadataBase = new URL(siteUrl());
  } catch {
    // A malformed APP_URL must not take every page down with it.
  }
  return {
    metadataBase,
    applicationName: 'Stoop',
    title: {
      default: 'Stoop',
      template: '%s · Stoop',
    },
    description:
      'Open-source team chat: channels, threads, huddles and docs, with an assistant Claude can operate over MCP.',
    robots: { index: false, follow: false },
  };
}

/**
 * The keyboard resizes the page rather than sliding over it.
 *
 * On Android Chrome the default lets the on-screen keyboard cover the bottom
 * of a full-height app, which is exactly where the composer is. Resizing keeps
 * the box you are typing in above the keyboard.
 *
 * `viewport-fit: cover` draws the page under the notch and the home indicator,
 * so the frame's colour reaches the edges instead of a band the app does not
 * control (an installed web app shows that band as white). Everything that
 * touches an edge pads itself with `env(safe-area-inset-*)`: the top bar, the
 * bottom of the app, toasts, the file preview, the full-screen share, the
 * cookie banner and the public pages' header and footer.
 */
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  interactiveWidget: 'resizes-content',
  viewportFit: 'cover',
};

/*
 * No `themeColor` export: it would mean writing a hex literal here, duplicating
 * a value that lives in `tokens.css` and drifting the first time the palette
 * moves. The browser chrome falls back to the page background, which is the
 * token.
 */

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Read per request, not at build: one image serves every install, and the
  // hosted project's address is configuration, not code.
  await connection();
  const auth = authConfigFromEnv();
  const realtime = realtimeConfigFromEnv();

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
        <Providers auth={auth} realtime={realtime}>
          {children}
        </Providers>
      </body>
    </html>
  );
}
