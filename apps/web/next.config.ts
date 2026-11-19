import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { NextConfig } from 'next';

/**
 * Fill in anything missing from the repository's `.env`.
 *
 * Next reads `.env` from its own project directory, and the one people fill in
 * lives at the root of the monorepo — so `STOOP_API_ORIGIN` was undefined
 * here, `rewrites()` returned nothing, and every call to the API was answered
 * by Next with a 404. Signing up looked broken while the API next door was
 * fine.
 *
 * `loadEnvFile` never overwrites a variable that is already set, so a value
 * exported for one run still wins, and a production image with no `.env` is
 * unaffected.
 */
function loadRootEnv(): void {
  const load = (process as NodeJS.Process & { loadEnvFile?: (path: string) => void }).loadEnvFile;
  // Node 20.12 and newer.
  if (typeof load !== 'function') return;

  // `next dev` runs with the web app as its working directory; the repository
  // root is two levels up.
  for (const candidate of [
    resolve(process.cwd(), '.env'),
    resolve(process.cwd(), '../..', '.env'),
  ]) {
    if (!existsSync(candidate)) continue;
    try {
      load(candidate);
    } catch {
      // Unreadable or malformed. Falling through leaves the previous behaviour.
    }
    return;
  }
}

loadRootEnv();

/**
 * In development the tRPC API is a separate Fastify process (apps/server, port
 * 3000). Rather than teach the browser client about a second origin — which
 * would drag CORS and cookie-domain problems into every request — the client
 * always calls the relative path `/api/trpc` and this rewrite forwards it.
 *
 * In production both are served from one origin, `STOOP_API_ORIGIN` is
 * unset, and no rewrite is installed.
 */
const apiOrigin = process.env.STOOP_API_ORIGIN;

/**
 * Object-storage origin, used to allow-list the image optimizer. Parsed
 * defensively: a malformed S3_ENDPOINT should degrade to "no remote images
 * optimized" rather than crash the build.
 */
const storageOrigin = (() => {
  const raw = process.env.S3_PUBLIC_URL ?? process.env.S3_ENDPOINT;
  if (!raw) return null;
  try {
    return new URL(raw);
  } catch {
    return null;
  }
})();

/**
 * The public pages with a Markdown version. The same list as
 * `lib/markdown-pages.ts`, which `lib/site.ts` reads; `next-config.test.ts`
 * fails if the two differ.
 *
 * Copied rather than imported because this file must import nothing local.
 * Next only resolves a `.ts` import here when the process runs from this
 * directory, and the image starts the server from `/app`: an import made the
 * published image crash on boot with "Cannot find module" (Oct 2026).
 */
const MARKDOWN_PAGES = ['/', '/slack-alternative', '/pricing', '/self-host', '/contact'];

/** `/pricing` → `pricing`; `/` → `index`. Same as `lib/markdown-pages.ts`. */
function markdownName(path: string): string {
  return path === '/' ? 'index' : path.slice(1);
}

/**
 * Markdown versions of the public pages, for AI agents (`lib/content/markdown.ts`).
 *
 * Two ways in, both answered by `app/agent-markdown/[name]`: the address
 * `/pricing.md` (what `llms.txt` links to), and `/pricing` itself when the
 * request says `Accept: text/markdown`, which is how agents that negotiate ask.
 * A browser never sends that header, so people always get the page.
 */
const markdownRewrites = MARKDOWN_PAGES.flatMap((path) => {
  const destination = `/agent-markdown/${markdownName(path)}`;
  return [
    { source: `/${markdownName(path)}.md`, destination },
    {
      source: path,
      has: [{ type: 'header' as const, key: 'accept', value: '(.*)text/markdown(.*)' }],
      destination,
    },
  ];
});

/**
 * Headers on every response.
 *
 * - `frame-ancestors 'self'` (and the older `X-Frame-Options`): nobody else can
 *   put Stoop in a frame and trick a click. `'self'` rather than `'none'` so
 *   the app's own PDF preview keeps working if files are ever served from the
 *   app's origin.
 * - No `script-src` rules: the app relies on inline scripts (the theme stamp,
 *   JSON-LD, Next's own bootstrap), and a policy that allowed them all would
 *   protect nothing. `base-uri`, `form-action` and `object-src` close the
 *   injection routes that do not need nonces.
 * - The microphone, camera and screen are allowed for this origin only, because
 *   huddles use them; location and USB are refused outright.
 */
const SECURITY_HEADERS = [
  {
    key: 'Content-Security-Policy',
    value: "frame-ancestors 'self'; base-uri 'self'; form-action 'self'; object-src 'none'",
  },
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  {
    key: 'Permissions-Policy',
    value: 'camera=(self), microphone=(self), display-capture=(self), geolocation=(), usb=()',
  },
];

const nextConfig: NextConfig = {
  // Off: the badge sat over the rail's avatar, then over the top bar, and it
  // shows up in every product screenshot taken from a dev server. Build errors
  // still open the overlay.
  devIndicators: false,

  reactStrictMode: true,

  /**
   * The hosted API (`app/api/[...path]`) loads the server from
   * `@stoop/server-core`, which Next must not bundle: it is built JavaScript
   * already, and it carries the Postgres driver, the S3 SDK and nodemailer,
   * which belong in `node_modules` at run time. Vercel's file tracing follows
   * the workspace link and ships them. Self-host never loads it.
   */
  serverExternalPackages: ['@stoop/server-core'],

  // Metadata always in `<head>`. Next streams it into the body for browsers and
  // only waits for crawlers it recognises; an AI agent missing from its list
  // would read a page with no title, canonical or `noindex` in the head.
  htmlLimitedBots: /.*/,

  // The link-preview images read the brand font from disk
  // (`components/marketing/og-image.tsx`); make sure a serverless build ships it.
  outputFileTracingIncludes: { '/**': ['./assets/fonts/*.woff'] },

  /**
   * The API origin, made visible to the browser.
   *
   * The rewrites below forward `/api/trpc`, `/auth/v1` and the rest, which is
   * why the client can use relative paths for them. A WebSocket upgrade cannot be
   * forwarded that way — a rewrite is an HTTP proxy rule, and the upgrade stops
   * being HTTP the moment the handshake completes. So in a split-origin setup
   * the realtime client has to dial the API directly, and needs to know where
   * it is.
   *
   * Derived from `STOOP_API_ORIGIN` rather than introduced as a second
   * variable: an operator configuring two names for one address is an operator
   * who will eventually set one of them. In production both halves are one
   * process, this is empty, and the client uses the page's own origin.
   */
  env: {
    NEXT_PUBLIC_STOOP_API_ORIGIN: apiOrigin ?? '',
  },

  /**
   * Build output directory. Overridable so the Playwright end-to-end server can
   * compile into its own folder instead of fighting a `pnpm dev` or `pnpm build`
   * running in the same checkout — two Next processes sharing one `.next` corrupt
   * each other's manifests, and the resulting failures look like application bugs.
   */
  distDir: process.env.NEXT_DIST_DIR ?? '.next',

  /**
   * Image optimization is on, served by sharp.
   *
   * People upload avatars straight off a phone and drop screenshots into work
   * items. Without this, every viewer downloads the original — a 5 MB photo
   * rendered at 32 px. Sharp resizes and re-encodes to AVIF or WebP once, then
   * caches, which matters most for exactly the self-hosters running this on a
   * small VPS.
   *
   * Sharp bundles libvips under LGPL-3.0-or-later. We link it unmodified and
   * dynamically, and the obligation is disclosed in NOTICE along with where to
   * get the source. See docs/PROJECT.md §3.
   */
  images: {
    formats: ['image/avif', 'image/webp'],
    // Attachments and avatars live in object storage, which is a different
    // origin from the app in most deployments. Restricted to the configured
    // storage host — a wildcard here would turn the optimizer into an open
    // image proxy for the whole internet.
    remotePatterns: storageOrigin
      ? [
          {
            protocol: storageOrigin.protocol.replace(':', '') as 'http' | 'https',
            hostname: storageOrigin.hostname,
            port: storageOrigin.port || undefined,
          },
        ]
      : [],
  },

  /**
   * No `transpilePackages`: the workspace packages ship built JavaScript and
   * declarations from `dist`, so Next consumes them like any other dependency.
   *
   * This is deliberate and load-bearing. Compiling them from source made the
   * client re-infer the whole 46-procedure `AppRouter` type on every check,
   * which is pathologically slow. `@stoop/api` is imported for types only
   * — `verbatimModuleSyntax` erases those imports, so its server-side
   * dependency tree (Drizzle, pg) never reaches a bundle.
   */

  async headers() {
    return [{ source: '/:path*', headers: SECURITY_HEADERS }];
  },

  async rewrites() {
    return { beforeFiles: markdownRewrites, afterFiles: apiRewrites(), fallback: [] };
  },
};

function apiRewrites() {
  if (!apiOrigin) return [];
  return [
    {
      source: '/api/trpc/:path*',
      destination: `${apiOrigin}/api/trpc/:path*`,
    },
    /**
     * The assistant turn, which is not a tRPC procedure — a turn is a loop of
     * model calls and tool calls, and a procedure would hold one transaction
     * across all of it. Without this rule the panel gets a 404 from Next in
     * development and works only in the single-process production image,
     * which is the worst possible place to find out.
     */
    {
      source: '/api/ai/:path*',
      destination: `${apiOrigin}/api/ai/:path*`,
    },
    /**
     * Avatars and workspace logos. The database stores `/api/media/<key>`
     * rather than a signed URL — a signature expires and the column would
     * fill with broken pictures — and the route that mints one lives on the
     * API process. Without this rule every picture 404s in development and
     * in the end-to-end suite while working in the single-process production
     * image, which is the worst possible place to discover it.
     */
    {
      source: '/api/media/:path*',
      destination: `${apiOrigin}/api/media/:path*`,
    },
    /**
     * The one-time setup link that creates a self-hosted install's first
     * owner. A Fastify route, like invitation redeem, for the same reason.
     */
    {
      source: '/api/setup/:path*',
      destination: `${apiOrigin}/api/setup/:path*`,
    },
    {
      source: '/api/setup',
      destination: `${apiOrigin}/api/setup`,
    },
    /** Which email-based sign-in screens the install can offer. */
    {
      source: '/api/sign-in/:path*',
      destination: `${apiOrigin}/api/sign-in/:path*`,
    },
    /**
     * The sign-in server (GoTrue), which the API process proxies at
     * `/auth/v1` on a self-hosted install. Browsers reach it at the app's own
     * address, as supabase-js expects, so in a split-origin setup it has to
     * pass through here first. Not under `/api`: `/auth/v1` is the path
     * supabase-js puts after the URL it is given.
     */
    {
      source: '/auth/v1/:path*',
      destination: `${apiOrigin}/auth/v1/:path*`,
    },
    {
      // Redeeming an invitation as a brand-new account is a Fastify route,
      // not tRPC, because the person has no session for tRPC's limiter to key
      // on. The join page posts to it relatively, so without this it 404s in
      // any split-origin setup — dev and the end-to-end suite — while working
      // in production, where one process serves both.
      source: '/api/invitations/:path*',
      destination: `${apiOrigin}/api/invitations/:path*`,
    },
  ];
}

export default nextConfig;
