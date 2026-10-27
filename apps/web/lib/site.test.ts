import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MARKDOWN_PAGES } from './markdown-pages';
import {
  PUBLIC_PAGES,
  absoluteUrl,
  isPublicPath,
  markdownPath,
  pageForMarkdownName,
  pageMetadata,
  publicPage,
} from './site';

beforeEach(() => {
  vi.stubEnv('APP_URL', 'https://stoop.devshipit.com');
});

/** Where a public path's page file lives in the app directory. */
function pageFile(path: string): string {
  const dir = path === '/' ? '' : path;
  return join(__dirname, '..', 'app', '(marketing)', dir, 'page.tsx');
}

describe('PUBLIC_PAGES', () => {
  it('lists each page once, and every listed page exists', () => {
    const paths = PUBLIC_PAGES.map((page) => page.path);
    expect(new Set(paths).size).toBe(paths.length);
    for (const path of paths) expect(existsSync(pageFile(path)), path).toBe(true);
  });

  it('keeps titles short enough to show uncut in a search result, and unique', () => {
    for (const page of PUBLIC_PAGES) {
      expect(page.title.length, page.title).toBeLessThanOrEqual(60);
      expect(page.title.length, page.title).toBeGreaterThanOrEqual(30);
    }
    expect(new Set(PUBLIC_PAGES.map((page) => page.title)).size).toBe(PUBLIC_PAGES.length);
  });

  it('keeps descriptions near 150 characters, and unique', () => {
    for (const page of PUBLIC_PAGES) {
      expect(page.description.length, page.description).toBeGreaterThanOrEqual(90);
      expect(page.description.length, page.description).toBeLessThanOrEqual(165);
    }
    expect(new Set(PUBLIC_PAGES.map((page) => page.description)).size).toBe(PUBLIC_PAGES.length);
  });

  it('has no em-dash in any title or description', () => {
    for (const page of PUBLIC_PAGES) expect(`${page.title} ${page.description}`).not.toMatch(/—/);
  });

  it('only marks listed pages as having a Markdown version', () => {
    const listed = PUBLIC_PAGES.map((page) => page.path);
    for (const path of MARKDOWN_PAGES) expect(listed).toContain(path);
  });
});

describe('addresses', () => {
  it('uses the bare origin for home and appends other paths', () => {
    expect(absoluteUrl('/')).toBe('https://stoop.devshipit.com');
    expect(absoluteUrl('/pricing')).toBe('https://stoop.devshipit.com/pricing');
  });

  it('maps pages to their Markdown address and back', () => {
    expect(markdownPath('/')).toBe('/index.md');
    expect(markdownPath('/pricing')).toBe('/pricing.md');
    expect(pageForMarkdownName('index')?.path).toBe('/');
    expect(pageForMarkdownName('pricing')?.path).toBe('/pricing');
    // A public page without a Markdown version, and a path that is not public.
    expect(pageForMarkdownName('legal/terms')).toBeNull();
    expect(pageForMarkdownName('w')).toBeNull();
  });

  it('recognises public paths for the analytics allow-list, and nothing in the app', () => {
    expect(isPublicPath('/')).toBe(true);
    expect(isPublicPath('/pricing/')).toBe(true);
    expect(isPublicPath('/pricing?plan=pro')).toBe(true);
    expect(isPublicPath('/w/acme-product')).toBe(false);
    expect(isPublicPath('/sign-in')).toBe(false);
    expect(isPublicPath('/invite/abc')).toBe(false);
  });

  it('refuses a path that is not listed', () => {
    expect(() => publicPage('/nope')).toThrow(/Not a public page/);
  });
});

describe('pageMetadata', () => {
  it('opts the page into indexing with an absolute canonical and the Markdown alternate', () => {
    const meta = pageMetadata('/pricing');
    expect(meta.robots).toEqual({ index: true, follow: true });
    expect(meta.alternates?.canonical).toBe('https://stoop.devshipit.com/pricing');
    expect(meta.alternates?.types).toEqual({
      'text/markdown': 'https://stoop.devshipit.com/pricing.md',
    });
    expect(meta.title).toEqual({ absolute: publicPage('/pricing').title });
  });

  it('names the site-wide preview image unless the page has its own', () => {
    expect(JSON.stringify(pageMetadata('/').openGraph)).toContain('/opengraph-image');
    expect(JSON.stringify(pageMetadata('/pricing', { ownImage: true }).openGraph)).not.toContain(
      'images',
    );
  });

  it('gives legal pages no Markdown alternate', () => {
    expect(pageMetadata('/legal/terms').alternates?.types).toBeUndefined();
  });
});
