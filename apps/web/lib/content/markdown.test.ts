import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PUBLIC_PAGES, hasMarkdown, publicPage } from '../site';
import { HOME_FAQ } from './home';
import { agentLink, allMarkdown, pageMarkdown } from './markdown';
import { COMPARE_ROWS } from './slack-alternative';

beforeEach(() => {
  vi.stubEnv('APP_URL', 'https://stoop.devshipit.com');
});

describe('pageMarkdown', () => {
  it('has a body for every page that says it has one, and none for the rest', () => {
    for (const page of PUBLIC_PAGES) {
      const text = pageMarkdown(page);
      if (hasMarkdown(page)) {
        expect(text, page.path).toMatch(/^# /);
        expect(text).toContain('Source: https://stoop.devshipit.com');
      } else {
        expect(text, page.path).toBeNull();
      }
    }
  });

  it('says what the page says: the same questions and comparison rows', () => {
    const home = pageMarkdown(publicPage('/')) ?? '';
    for (const item of HOME_FAQ) expect(home).toContain(`### ${item.q}`);
    const compare = pageMarkdown(publicPage('/slack-alternative')) ?? '';
    for (const row of COMPARE_ROWS) expect(compare).toContain(`| ${row.label} |`);
  });

  it('leaves no template placeholders behind', () => {
    expect(allMarkdown(PUBLIC_PAGES)).not.toMatch(/\$\{|undefined|NaN/);
  });
});

describe('agentLink', () => {
  it('points agents at the Markdown version when there is one', () => {
    expect(agentLink('/pricing')).toBe('https://stoop.devshipit.com/pricing.md');
    expect(agentLink('/legal/terms')).toBe('https://stoop.devshipit.com/legal/terms');
  });
});
