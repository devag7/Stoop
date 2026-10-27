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
    expect(html('STOOP_API_ORIGIN and DATABASE_URL')).not.toContain('<em>');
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

describe('mentions', () => {
  const withMentions = (body: string, mentions: Parameters<typeof RichText>[0]['mentions']) =>
    renderToStaticMarkup(createElement(RichText, { body, mentions }));

  it('highlights a mentioned person by full name or first name', () => {
    const mentions = [{ labels: ['Ada Lovelace', 'Ada'] }];
    expect(withMentions('@Ada could you look?', mentions)).toContain(
      'text-mention">@Ada</span> could you look?',
    );
    expect(withMentions('thanks @Ada Lovelace!', mentions)).toContain('>@Ada Lovelace</span>!');
  });

  it('uses the warm pill when the reader is the one mentioned', () => {
    const out = withMentions('@Grace over to you', [{ labels: ['Grace'], self: true }]);
    expect(out).toContain('text-mention-self');
  });

  it('leaves an @ in front of anyone the message did not mention as plain text', () => {
    const out = withMentions('email @Bob about it', [{ labels: ['Ada'] }]);
    expect(out).not.toContain('<span');
    expect(out).toContain('email @Bob about it');
  });

  it('does not match a longer word that only starts with the name', () => {
    expect(withMentions('@Adaline is new', [{ labels: ['Ada'] }])).not.toContain('<span');
  });

  it('never highlights inside code', () => {
    expect(withMentions('`@Ada`', [{ labels: ['Ada'] }])).not.toContain('text-mention');
  });

  it('treats special characters in a name as text, not as a pattern', () => {
    const out = withMentions('ping @J.R. now', [{ labels: ['J.R.'] }]);
    expect(out).toContain('>@J.R.</span>');
    expect(withMentions('ping @JxRx now', [{ labels: ['J.R.'] }])).not.toContain('<span');
  });
});
