import { CURRENCIES, PLANS, PRICES } from '@stoop/shared/plans';
import type { Faq } from './content/types';
import { siteUrl } from './edition';
import { CONTACT_EMAIL } from './marketing';
import { absoluteUrl, publicPage } from './site';

/**
 * Structured data for the public pages (schema.org JSON-LD).
 *
 * One graph per page. The organisation, the website and the product have
 * fixed `@id`s under the site's origin, so every page describes the same three
 * things and a search engine joins them into one entity rather than nine. All
 * figures come from the plan catalogue the pages render from, so the markup
 * cannot disagree with the text beside it.
 *
 * There are no ratings or reviews here, and there must not be until real ones
 * exist: inventing them breaks Google's rules and the owner's.
 */

type Node = Record<string, unknown>;

/**
 * Profiles that are the same entity as Stoop. Empty until the repository is
 * public; add its GitHub URL (and any official profile) on launch day.
 */
export const SAME_AS: string[] = [];

export const ids = {
  organization: () => `${siteUrl()}/#organization`,
  website: () => `${siteUrl()}/#website`,
  software: () => `${siteUrl()}/#software`,
};

export function organizationNode(): Node {
  return {
    '@type': 'Organization',
    '@id': ids.organization(),
    name: 'Stoop',
    description:
      'Stoop builds open-source team chat: a cheaper alternative to Slack, hosted or self-hosted.',
    url: absoluteUrl('/'),
    logo: { '@type': 'ImageObject', url: absoluteUrl('/apple-icon'), width: 180, height: 180 },
    email: CONTACT_EMAIL,
    founder: { '@type': 'Person', name: 'Dev Agarwalla' },
    contactPoint: {
      '@type': 'ContactPoint',
      contactType: 'customer support',
      email: CONTACT_EMAIL,
      availableLanguage: 'en',
      url: absoluteUrl('/contact'),
    },
    ...(SAME_AS.length > 0 ? { sameAs: SAME_AS } : {}),
  };
}

export function websiteNode(): Node {
  return {
    '@type': 'WebSite',
    '@id': ids.website(),
    name: 'Stoop',
    alternateName: 'Stoop team chat',
    url: absoluteUrl('/'),
    inLanguage: 'en',
    publisher: { '@id': ids.organization() },
  };
}

/** Every plan in both currencies, monthly billing, per person per month. */
function offers(): Node[] {
  const list: Node[] = [];
  for (const currency of CURRENCIES) {
    list.push({
      '@type': 'Offer',
      name: `${PLANS.free.name} (${currency})`,
      price: '0',
      priceCurrency: currency,
      availability: 'https://schema.org/InStock',
      url: absoluteUrl('/pricing'),
    });
    for (const plan of ['pro', 'business'] as const) {
      const price = (PRICES[plan][currency].monthly / 100).toFixed(2);
      list.push({
        '@type': 'Offer',
        name: `${PLANS[plan].name} (${currency})`,
        price,
        priceCurrency: currency,
        availability: 'https://schema.org/InStock',
        url: absoluteUrl('/pricing'),
        priceSpecification: {
          '@type': 'UnitPriceSpecification',
          price,
          priceCurrency: currency,
          unitText: 'per person per month',
          billingDuration: 'P1M',
        },
      });
    }
  }
  return list;
}

export function softwareNode(): Node {
  return {
    '@type': 'SoftwareApplication',
    '@id': ids.software(),
    name: 'Stoop',
    url: absoluteUrl('/'),
    description: publicPage('/').description,
    applicationCategory: 'BusinessApplication',
    applicationSubCategory: 'Team chat',
    operatingSystem: 'Web',
    isAccessibleForFree: true,
    license: 'https://www.apache.org/licenses/LICENSE-2.0',
    publisher: { '@id': ids.organization() },
    featureList: [
      'Channels, threads and direct messages',
      'Huddles with audio, video and screen sharing',
      'Collaborative documents',
      'Workflows and reminders',
      'AI assistant with your own provider key',
      'Claude access over MCP',
      'Free self-hosted edition',
    ],
    offers: offers(),
  };
}

export function faqNode(path: string, items: Faq[]): Node {
  return {
    '@type': 'FAQPage',
    '@id': `${absoluteUrl(path)}#faq`,
    mainEntity: items.map((item) => ({
      '@type': 'Question',
      name: item.q,
      acceptedAnswer: { '@type': 'Answer', text: item.a },
    })),
  };
}

/** Home › Page, for any page below the root. */
export function breadcrumbNode(path: string): Node {
  return {
    '@type': 'BreadcrumbList',
    '@id': `${absoluteUrl(path)}#breadcrumb`,
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: absoluteUrl('/') },
      { '@type': 'ListItem', position: 2, name: publicPage(path).name, item: absoluteUrl(path) },
    ],
  };
}

export function webPageNode(path: string, type = 'WebPage'): Node {
  const page = publicPage(path);
  const url = absoluteUrl(path);
  return {
    '@type': type,
    '@id': `${url}#webpage`,
    url,
    name: page.title,
    description: page.description,
    inLanguage: 'en',
    isPartOf: { '@id': ids.website() },
    ...(page.group === 'product' ? { about: { '@id': ids.software() } } : {}),
    ...(path === '/' ? {} : { breadcrumb: { '@id': `${url}#breadcrumb` } }),
  };
}

/**
 * The graph for one public page: the three shared entities, the page itself,
 * its breadcrumb, and its questions if it shows any.
 */
export function pageGraph(
  path: string,
  options: { type?: string; faq?: Faq[] } = {},
): Record<string, unknown> {
  const nodes: Node[] = [
    organizationNode(),
    websiteNode(),
    softwareNode(),
    webPageNode(path, options.type),
  ];
  if (path !== '/') nodes.push(breadcrumbNode(path));
  if (options.faq && options.faq.length > 0) nodes.push(faqNode(path, options.faq));
  return { '@context': 'https://schema.org', '@graph': nodes };
}

/** The graph as a string safe to put inside a `<script>` element. */
export function serializeJsonLd(graph: Record<string, unknown>): string {
  return JSON.stringify(graph).replace(/</g, '\\u003c');
}
