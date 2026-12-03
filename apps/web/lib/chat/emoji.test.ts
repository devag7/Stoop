import { describe, expect, it } from 'vitest';

import { EMOJI_BY_SHORTCODE, EMOJI_GROUPS, glyphFor, searchEmoji, withGlyphs } from './emoji';

/**
 * The reaction vocabulary.
 *
 * The API has always taken any shortcode matching `^[a-z0-9_+-]+$`; this map is
 * a convenience over that vocabulary, not the vocabulary itself. The tests that
 * matter are the ones proving it stays a convenience — a shortcode outside it
 * has to keep working and keep rendering as something a person can read.
 */
describe('glyphFor', () => {
  it('resolves a shortcode in the set', () => {
    expect(glyphFor('thumbsup')).toBe('👍');
  });

  it('falls back to the shortcode itself rather than to nothing', () => {
    // A reaction added through the API with something outside the set still
    // has a count beside it. An empty button holding "3" is unreadable; the
    // word is not.
    expect(glyphFor('shipit')).toBe('shipit');
  });
});

describe('searchEmoji', () => {
  it('puts prefix matches ahead of substring matches', () => {
    // Typing "th" wants `thumbsup`, not `face_with_th…`. Without the ordering
    // the first row of the grid is whatever happened to be declared first.
    const results = searchEmoji('th').map(([shortcode]) => shortcode);
    expect(results[0]).toBe('thumbsup');
    expect(results).toContain('thumbsdown');
  });

  it('ignores the colons people type out of habit', () => {
    expect(searchEmoji(':tada:').map(([shortcode]) => shortcode)).toContain('tada');
  });

  it('returns the head of the set for an empty query, not nothing', () => {
    expect(searchEmoji('').length).toBeGreaterThan(0);
  });

  it('is empty for a query that matches nothing, rather than falling back to everything', () => {
    // Silently showing the whole set on no match reads as the search being
    // broken, and the picker says so in words instead.
    expect(searchEmoji('zzzznotanemoji')).toEqual([]);
  });

  it('honours the limit, so the grid cannot be asked to render the whole set', () => {
    expect(searchEmoji('', 12)).toHaveLength(12);
  });
});

describe('the set itself', () => {
  it('uses shortcodes the API would accept', () => {
    // `^[a-z0-9_+-]+$` is the server's rule. A shortcode here that fails it is
    // a button that always errors.
    const invalid = Object.keys(EMOJI_BY_SHORTCODE).filter(
      (shortcode) => !/^[a-z0-9_+-]+$/.test(shortcode),
    );
    expect(invalid).toEqual([]);
  });

  it('has no shortcode in two groups', () => {
    // A duplicate renders twice in the grid and makes the counts in this file
    // disagree with themselves.
    const all = EMOJI_GROUPS.flatMap((group) => group.emoji.map(([shortcode]) => shortcode));
    expect(all.length).toBe(new Set(all).size);
  });

  it('covers the three the hover row offers', () => {
    // Those three are rendered through `glyphFor` now. If they ever left the
    // set they would render as their own names beside the other two glyphs.
    for (const shortcode of ['thumbsup', 'eyes', 'tada']) {
      expect(EMOJI_BY_SHORTCODE[shortcode]).toBeDefined();
    }
  });
});

describe('withGlyphs', () => {
  it('shows a reaction notification as its emoji', () => {
    expect(withGlyphs(':thumbsup:')).toBe(EMOJI_BY_SHORTCODE.thumbsup);
  });

  it('replaces every known code in a sentence', () => {
    expect(withGlyphs('ship it :tada: :thumbsup:')).toBe(
      `ship it ${EMOJI_BY_SHORTCODE.tada} ${EMOJI_BY_SHORTCODE.thumbsup}`,
    );
  });

  it('leaves times and unknown codes as typed', () => {
    expect(withGlyphs('at 10:30:00')).toBe('at 10:30:00');
    expect(withGlyphs(':not_an_emoji:')).toBe(':not_an_emoji:');
  });
});
