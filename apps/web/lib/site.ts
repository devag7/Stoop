import type { Metadata } from 'next';
import { siteUrl } from './edition';
import { MARKDOWN_PAGES, markdownName } from './markdown-pages';
import { perPersonMonthly } from './marketing';

/**
 * Every public page of the hosted product, in one list.
 *
 * The sitemap, `llms.txt`, the Markdown versions for AI agents, the analytics
 * allow-list, breadcrumbs and each page's `<head>` all read this list, so a
 * page added here is announced everywhere at once and a page missing from it
 * is announced nowhere. Titles are written whole (no " · Stoop" template) and
 * kept to 60 characters so a search result shows them uncut; descriptions stay
 * near 150 characters for the same reason.
 */

export type PageGroup = 'product' | 'company' | 'legal';

export interface PublicPage {
  /** `/` or `/pricing`: no trailing slash. */
  path: string;
  /** The short name used in breadcrumbs and link lists. */
  name: string;
  /** The full `<title>`. */
  title: string;
  description: string;
  group: PageGroup;
  changeFrequency: 'weekly' | 'monthly' | 'yearly';
  priority: number;
}

const PRO_USD = perPersonMonthly('pro', 'USD', false);
const PRO_INR = perPersonMonthly('pro', 'INR', false);
const BUSINESS_USD = perPersonMonthly('business', 'USD', false);
const BUSINESS_INR = perPersonMonthly('business', 'INR', false);

export const PUBLIC_PAGES: readonly PublicPage[] = [
  {
    path: '/',
    name: 'Home',
    title: 'Stoop: open-source Slack alternative for team chat',
    description: `Channels, threads, huddles, docs and an AI assistant for ${PRO_USD} a person a month, less than half of Slack. Free forever when you host it yourself.`,
    group: 'product',
    changeFrequency: 'weekly',
    priority: 1,
  },
  {
    path: '/slack-alternative',
    name: 'Stoop vs Slack',
    title: 'Slack alternative: Stoop vs Slack on price and features',
    description: `How Stoop compares with Slack: ${PRO_USD} against $8.75 a person, open source, self-hostable, and where Slack is still the better choice.`,
    group: 'product',
    changeFrequency: 'monthly',
    priority: 0.9,
  },
  {
    path: '/pricing',
    name: 'Pricing',
    title: `Stoop pricing: Free, Pro ${PRO_USD} and Business ${BUSINESS_USD} a person`,
    description: `Free, Pro at ${PRO_USD} (${PRO_INR}) and Business at ${BUSINESS_USD} (${BUSINESS_INR}) per person per month, 20% off yearly. Pay in rupees or dollars.`,
    group: 'product',
    changeFrequency: 'monthly',
    priority: 0.8,
  },
  {
    path: '/self-host',
    name: 'Self-host',
    title: 'Self-hosted Slack alternative, free and open source · Stoop',
    description:
      'Run Stoop on your own server for free: every feature, no seat limits, Apache-2.0. One command installs four containers on any Linux box with Docker.',
    group: 'product',
    changeFrequency: 'monthly',
    priority: 0.7,
  },
  {
    path: '/contact',
    name: 'Contact',
    title: 'Contact Stoop: support, billing and privacy questions',
    description:
      'Email the people who build Stoop about the product, a plan, a payment or your data. A person reads every message and replies within two working days.',
    group: 'company',
    changeFrequency: 'yearly',
    priority: 0.4,
  },
  {
    path: '/legal/terms',
    name: 'Terms of service',
    title: "Terms of service for Stoop's hosted team chat",
    description:
      'The agreement between you and the operator of the hosted Stoop service: accounts, acceptable use, payment, ending the service and liability.',
    group: 'legal',
    changeFrequency: 'yearly',
    priority: 0.2,
  },
  {
    path: '/legal/privacy',
    name: 'Privacy policy',
    title: 'Privacy policy: what Stoop collects and why',
    description:
      'What the hosted Stoop service collects, why, who processes it, how long it is kept, and how to see, export or delete your data.',
    group: 'legal',
    changeFrequency: 'yearly',
    priority: 0.2,
  },
  {
    path: '/legal/refunds',
    name: 'Cancellation and refund policy',
    title: 'Stoop cancellation and refund policy for paid plans',
    description:
      'How to cancel a paid Stoop plan, what happens to your workspace afterwards, and when a payment is refunded.',
    group: 'legal',
    changeFrequency: 'yearly',
    priority: 0.2,
  },
  {
    path: '/legal/shipping',
    name: 'Delivery policy',
    title: "Delivery policy: how Stoop's online service is delivered",
    description:
      'Stoop is software delivered online. Nothing is shipped: a paid plan takes effect in your workspace as soon as the payment is confirmed.',
    group: 'legal',
    changeFrequency: 'yearly',
    priority: 0.2,
  },
];

/** The entry for a path. Throws for a path that is not listed, so a typo fails the build. */
export function publicPage(path: string): PublicPage {
  const page = PUBLIC_PAGES.find((entry) => entry.path === path);
  if (!page) throw new Error(`Not a public page: ${path}`);
  return page;
}

/** Whether a browser path is one of the public pages (query and trailing slash ignored). */
export function isPublicPath(pathname: string): boolean {
  const path = pathname.split(/[?#]/)[0]?.replace(/(.)\/+$/, '$1') ?? '';
  return PUBLIC_PAGES.some((page) => page.path === path);
}

/** `absoluteUrl('/pricing')` → `https://stoop.devshipit.com/pricing`; `/` is the bare origin. */
export function absoluteUrl(path: string, env?: Record<string, string | undefined>): string {
  const base = siteUrl(env);
  return path === '/' ? base : `${base}${path}`;
}

/** Whether a page has a Markdown version for AI agents. */
export function hasMarkdown(page: PublicPage): boolean {
  return MARKDOWN_PAGES.includes(page.path);
}

/** Where the Markdown version of a page lives: `/pricing.md`, and `/index.md` for home. */
export function markdownPath(path: string): string {
  return `/${markdownName(path)}.md`;
}

/** The page whose Markdown name this is (`pricing`, `index`), or `null`. */
export function pageForMarkdownName(name: string): PublicPage | null {
  const page = PUBLIC_PAGES.find((entry) => markdownName(entry.path) === name);
  return page && hasMarkdown(page) ? page : null;
}

/**
 * The `<head>` of a public page: title, description, canonical link, the
 * Markdown alternate, and the link preview. Search engines may index it; the
 * root layout marks everything else `noindex`.
 *
 * `ownImage` is for a page with its own `opengraph-image.tsx`: the image is left
 * out here so Next fills in that file's URL (hashed when it sits in a route
 * group). Otherwise the site-wide picture is named explicitly, because a page
 * that sets `openGraph` replaces its parent's, image included.
 */
export function pageMetadata(path: string, { ownImage = false } = {}): Metadata {
  const page = publicPage(path);
  const url = absoluteUrl(path);
  const images = ownImage
    ? {}
    : { images: [{ url: '/opengraph-image', width: 1200, height: 630, alt: page.title }] };
  return {
    title: { absolute: page.title },
    description: page.description,
    robots: { index: true, follow: true },
    alternates: {
      canonical: url,
      ...(hasMarkdown(page) ? { types: { 'text/markdown': absoluteUrl(markdownPath(path)) } } : {}),
    },
    openGraph: {
      type: 'website',
      url,
      siteName: 'Stoop',
      locale: 'en_US',
      title: page.title,
      description: page.description,
      ...images,
    },
    twitter: {
      card: 'summary_large_image',
      title: page.title,
      description: page.description,
      ...images,
    },
  };
}
