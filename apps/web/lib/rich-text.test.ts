import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { RichText } from './rich-text';

const html = (body: string) => renderToStaticMarkup(createElement(RichText, { body }));

describe('inline marks', () => {
  it('renders the four marks', () => {
    expect(html('*bold*')).toContain('<strong>bold</strong>');
    expect(html('_italic_')).toContain('<em>italic</em>');
    expect(html('~gone~')).toContain('gone</s>');
    expect(html('`code`')).toContain('>code</code>');
  });

  it('italicizes a word with a boundary on each side', () => {
    expect(html('use _this_ one')).toContain('use <em>this</em> one');
    expect(html('(_this_)')).toContain('<em>this</em>');
    expect(html('_start_ of a line')).toContain('<em>start</em>');
  });

  it('leaves identifiers alone, underscores and all', () => {
    // The bug this pins: every pair of underscores used to be a mark.
    expect(html('rename snake_case_name today')).toContain('snake_case_name');
    expect(html('rename snake_case_name today')).not.toContain('<em>');
    expect(html('SPRINTWIRE_API_ORIGIN and DATABASE_URL')).not.toContain('<em>');
  });

  it('keeps the shrug intact', () => {
    expect(html('no idea ¯\\_(ツ)_/¯')).toContain('¯\\_(ツ)_/¯');
    expect(html('no idea ¯\\_(ツ)_/¯')).not.toContain('<em>');
  });

  it('shows what an asterisk does inside code, unformatted', () => {
    expect(html('`*not bold*`')).toContain('*not bold*');
    expect(html('`*not bold*`')).not.toContain('<strong>');
  });
});
