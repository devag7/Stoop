import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import nextConfig from '../next.config';
import { MARKDOWN_PAGES, markdownName } from './markdown-pages';

const CONFIG_PATH = resolve(__dirname, '../next.config.ts');

describe('next.config.ts', () => {
  it('imports nothing local, so the image can load it from /app', () => {
    // Next resolves a local `.ts` import in the config only when the process
    // runs from apps/web. The image does not, and crashed on boot.
    const source = readFileSync(CONFIG_PATH, 'utf8');
    expect(source).not.toMatch(/\bfrom\s+['"]\.{1,2}\//);
    expect(source).not.toMatch(/\brequire\(\s*['"]\.{1,2}\//);
  });

  it('has a Markdown rewrite for exactly the pages in lib/markdown-pages.ts', async () => {
    const rewrites = await nextConfig.rewrites?.();
    if (!rewrites || Array.isArray(rewrites)) throw new Error('expected grouped rewrites');
    const fromConfig = (rewrites.beforeFiles ?? [])
      .map((rewrite) => rewrite.source)
      .filter((source) => source.endsWith('.md'))
      .sort();
    const expected = MARKDOWN_PAGES.map((path) => `/${markdownName(path)}.md`).sort();
    expect(fromConfig).toEqual(expected);
  });
});
