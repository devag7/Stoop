import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HOME_FAQ } from './content/home';
import { pageGraph, serializeJsonLd } from './json-ld';

beforeEach(() => {
  vi.stubEnv('APP_URL', 'https://stoop.devshipit.com');
});

type Node = Record<string, unknown>;
const nodes = (graph: Record<string, unknown>) => graph['@graph'] as Node[];
const ofType = (graph: Record<string, unknown>, type: string) =>
  nodes(graph).filter((node) => node['@type'] === type);

describe('pageGraph', () => {
  it('describes the same organisation, website and product on every page', () => {
    const home = pageGraph('/');
    const pricing = pageGraph('/pricing');
    for (const type of ['Organization', 'WebSite', 'SoftwareApplication']) {
      expect(ofType(home, type)).toHaveLength(1);
      expect(ofType(home, type)[0]?.['@id']).toBe(ofType(pricing, type)[0]?.['@id']);
    }
    expect(ofType(home, 'Organization')[0]?.['@id']).toBe(
      'https://stoop.devshipit.com/#organization',
    );
  });

  it('prices every plan in both currencies from the plan catalogue', () => {
    const software = ofType(pageGraph('/'), 'SoftwareApplication')[0] as Node;
    const offers = software.offers as Node[];
    expect(offers).toHaveLength(6);
    expect(offers).toContainEqual(
      expect.objectContaining({ name: 'Pro (USD)', price: '4.00', priceCurrency: 'USD' }),
    );
    expect(offers).toContainEqual(
      expect.objectContaining({ name: 'Business (INR)', price: '699.00', priceCurrency: 'INR' }),
    );
  });

  it('carries no ratings or reviews', () => {
    const text = JSON.stringify(pageGraph('/'));
    expect(text).not.toMatch(/aggregateRating|"review"/i);
  });

  it('adds a breadcrumb below the root, and none on home', () => {
    expect(ofType(pageGraph('/'), 'BreadcrumbList')).toHaveLength(0);
    const crumbs = ofType(pageGraph('/pricing'), 'BreadcrumbList')[0] as Node;
    expect(crumbs.itemListElement).toEqual([
      expect.objectContaining({ position: 1, item: 'https://stoop.devshipit.com' }),
      expect.objectContaining({ position: 2, name: 'Pricing' }),
    ]);
  });

  it('includes the questions the page shows, word for word', () => {
    const faq = ofType(pageGraph('/', { faq: HOME_FAQ }), 'FAQPage')[0] as Node;
    const questions = faq.mainEntity as Node[];
    expect(questions).toHaveLength(HOME_FAQ.length);
    expect(questions[0]?.name).toBe(HOME_FAQ[0]?.q);
  });

  it('types the page as asked', () => {
    expect(ofType(pageGraph('/contact', { type: 'ContactPage' }), 'ContactPage')).toHaveLength(1);
  });
});

describe('serializeJsonLd', () => {
  it('cannot close the script element it sits in', () => {
    const text = serializeJsonLd({ name: '</script><script>alert(1)</script>' });
    expect(text).not.toContain('</script>');
    expect(JSON.parse(text).name).toBe('</script><script>alert(1)</script>');
  });
});
