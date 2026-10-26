import { describe, expect, it } from 'vitest';

import { parseDay, parseSearch } from './search-query.js';

describe('reading modifiers out of a search', () => {
  it('leaves an ordinary search alone', () => {
    expect(parseSearch('the auth decision')).toEqual({
      text: 'the auth decision',
      filters: [],
      before: null,
      after: null,
    });
  });

  it('takes the modifiers out and keeps the words', () => {
    const parsed = parseSearch('deploy from:@ada in:#engineering');
    expect(parsed.text).toBe('deploy');
    expect(parsed.filters).toEqual([
      { key: 'from', value: 'ada' },
      { key: 'in', value: 'engineering' },
    ]);
  });

  it('accepts a modifier anywhere, with or without the @ and #', () => {
    expect(parseSearch('from:ada deploy').filters).toEqual([{ key: 'from', value: 'ada' }]);
    expect(parseSearch('in:eng deploy').filters).toEqual([{ key: 'in', value: 'eng' }]);
    expect(parseSearch('from:@ada deploy in:#eng').text).toBe('deploy');
  });

  it('is case-insensitive about the key, and keeps the value as typed', () => {
    expect(parseSearch('FROM:@Ada').filters).toEqual([{ key: 'from', value: 'Ada' }]);
  });

  it('reads a quoted name with a space in it', () => {
    expect(parseSearch('from:"Ada Lovelace" notes').filters).toEqual([
      { key: 'from', value: 'Ada Lovelace' },
    ]);
    expect(parseSearch('from:"Ada Lovelace" notes').text).toBe('notes');
  });

  it('understands has:link and has:file, and nothing else', () => {
    expect(parseSearch('has:link').filters).toEqual([{ key: 'has', value: 'link' }]);
    expect(parseSearch('has:FILE report').filters).toEqual([{ key: 'has', value: 'file' }]);
    // Not understood, so it stays a word to search for.
    expect(parseSearch('has:reaction').text).toBe('has:reaction');
  });

  it('reads before: and after: as days', () => {
    const parsed = parseSearch('deploy after:2026-09-01 before:2026-09-15');
    expect(parsed.after).toEqual(new Date('2026-09-01T00:00:00.000Z'));
    expect(parsed.before).toEqual(new Date('2026-09-15T00:00:00.000Z'));
    expect(parsed.text).toBe('deploy');
  });

  it('leaves a date that is not a date in the text', () => {
    expect(parseSearch('before:someday').text).toBe('before:someday');
    expect(parseSearch('before:2026-02-31').before).toBeNull();
    expect(parseSearch('before:2026-02-31').text).toBe('before:2026-02-31');
  });

  it('can be nothing but modifiers', () => {
    const parsed = parseSearch('from:@ada in:#eng');
    expect(parsed.text).toBe('');
    expect(parsed.filters).toHaveLength(2);
  });

  it('does not mistake a word that merely ends in a key for a modifier', () => {
    // `admin:` is not `in:`; a word boundary is what separates them.
    expect(parseSearch('admin:root').filters).toEqual([]);
    expect(parseSearch('admin:root').text).toBe('admin:root');
  });

  it('drops a modifier with an empty value rather than filtering on nothing', () => {
    expect(parseSearch('from:@ deploy').filters).toEqual([]);
  });
});

describe('parseDay', () => {
  it('only accepts real calendar days', () => {
    expect(parseDay('2026-09-01')).toEqual(new Date('2026-09-01T00:00:00.000Z'));
    expect(parseDay('2026-13-01')).toBeNull();
    expect(parseDay('2026-02-30')).toBeNull();
    expect(parseDay('26-09-01')).toBeNull();
  });
});
