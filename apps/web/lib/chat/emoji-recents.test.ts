import { describe, expect, it } from 'vitest';

import { mergeRecent, quickReactions } from './emoji-recents';

describe('mergeRecent', () => {
  it('puts the newest first and keeps each emoji once', () => {
    expect(mergeRecent(['a', 'b', 'c'], 'b')).toEqual(['b', 'a', 'c']);
    expect(mergeRecent([], 'a')).toEqual(['a']);
  });

  it('is capped, dropping the oldest', () => {
    const many = Array.from({ length: 16 }, (_, i) => `e${i}`);
    const next = mergeRecent(many, 'fresh');
    expect(next).toHaveLength(16);
    expect(next[0]).toBe('fresh');
    expect(next).not.toContain('e15');
  });
});

describe('quickReactions', () => {
  it('is the familiar three before anything has been used', () => {
    expect(quickReactions([])).toEqual(['thumbsup', 'eyes', 'tada']);
  });

  it('becomes your own, most recent first', () => {
    expect(quickReactions(['fire', 'heart', 'rocket'])).toEqual(['fire', 'heart', 'rocket']);
  });

  it('tops up with defaults without repeating one', () => {
    expect(quickReactions(['tada'])).toEqual(['tada', 'thumbsup', 'eyes']);
  });

  it('skips a shortcode that has no glyph to show', () => {
    expect(quickReactions(['not_a_real_emoji', 'fire'])).toEqual(['fire', 'thumbsup', 'eyes']);
  });
});
