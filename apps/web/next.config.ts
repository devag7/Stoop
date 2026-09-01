import type { NextConfig } from 'next';

/**
 * In development the tRPC API is a separate Fastify process (apps/server, port
 * 3000). Rather than teach the browser client about a second origin — which
 * would drag CORS and cookie-domain problems into every request — the client
 * always calls the relative path `/api/trpc` and this rewrite forwards it.
 *
 * In production both are served from one origin, `SPRINTWIRE_API_ORIGIN` is
 * unset, and no rewrite is installed.
 */
const apiOrigin = process.env.SPRINTWIRE_API_ORIGIN;

const nextConfig: NextConfig = {
  reactStrictMode: true,

  /**
   * Image optimization is off, and `sharp` is excluded from installs.
   *
   * Next pulls sharp in optionally, and sharp bundles libvips under
   * LGPL-3.0-or-later. Shipping that inside our container would attach
   * relinking obligations to a distributed binary, for a feature this product
   * barely uses — avatars and attachments are served straight from object
   * storage. Dropping it keeps the licence story clean and takes tens of
   * megabytes out of the image.
   */
  images: { unoptimized: true },

  /**
   * No `transpilePackages`: the workspace packages ship built JavaScript and
   * declarations from `dist`, so Next consumes them like any other dependency.
   *
   * This is deliberate and load-bearing. Compiling them from source made the
   * client re-infer the whole 46-procedure `AppRouter` type on every check,
   * which is pathologically slow. `@sprintwire/api` is imported for types only
   * — `verbatimModuleSyntax` erases those imports, so its server-side
   * dependency tree (Drizzle, pg) never reaches a bundle.
   */

  async rewrites() {
    if (!apiOrigin) return [];
    return [
      {
        source: '/api/trpc/:path*',
        destination: `${apiOrigin}/api/trpc/:path*`,
      },
    ];
  },
};

export default nextConfig;
