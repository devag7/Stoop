/**
 * Search modifiers: `from:@ada in:#engineering has:link before:2026-09-01 deploy`.
 *
 * People already type these — every chat tool has taught them — and a box that
 * matches the literal text `from:@ada` against message bodies finds nothing and
 * looks broken. So they are read here, once, and everything else is left as the
 * words to search for.
 *
 * Pure, and in one place: the router applies it and the palette shows what was
 * understood (the router echoes the filters back), so the two can never disagree
 * about what a modifier means.
 *
 * ## What a modifier means
 *
 * Modifiers describe *messages* — who wrote it, where, when, whether it has a
 * link or a file. A work item has no "channel", so the moment one is present the
 * search is about messages, and the router says so rather than returning tasks
 * that ignore the filter.
 *
 * A value that is not understood (`before:someday`) is left in the text, not
 * dropped: what somebody typed should still be searched for.
 */

export type SearchFilter =
  | { key: 'from'; value: string }
  | { key: 'in'; value: string }
  | { key: 'has'; value: 'link' | 'file' }
  | { key: 'before'; value: string }
  | { key: 'after'; value: string };

export interface ParsedSearch {
  /** What is left to match against words. May be empty: `from:@ada` alone is a real search. */
  text: string;
  filters: SearchFilter[];
  before: Date | null;
  after: Date | null;
}

const TOKEN = /\b(from|in|has|before|after):("[^"]+"|\S+)/gi;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `2026-09-01` → midnight UTC that day. Null for anything that is not a real calendar date. */
export function parseDay(value: string): Date | null {
  const match = ISO_DATE.exec(value);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  // `new Date(Date.UTC(2026, 1, 31))` is March 3rd, not an error — so round-trip it.
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
    ? date
    : null;
}

export function parseSearch(input: string): ParsedSearch {
  const filters: SearchFilter[] = [];
  let before: Date | null = null;
  let after: Date | null = null;

  const text = input
    .replace(TOKEN, (whole, rawKey: string, rawValue: string) => {
      const key = rawKey.toLowerCase();
      const value = rawValue.replace(/^"|"$/g, '').trim();

      if (key === 'from' || key === 'in') {
        // A leading `@` or `#` is how people write it and is not part of the name.
        const name = value.replace(/^[@#]/, '').trim();
        if (!name) return whole;
        filters.push({ key, value: name });
        return ' ';
      }
      if (key === 'has') {
        const what = value.toLowerCase();
        if (what !== 'link' && what !== 'file') return whole;
        filters.push({ key: 'has', value: what });
        return ' ';
      }
      const day = parseDay(value);
      if (!day) return whole;
      if (key === 'before') before = day;
      else after = day;
      filters.push({ key: key as 'before' | 'after', value });
      return ' ';
    })
    .replace(/\s+/g, ' ')
    .trim();

  return { text, filters, before, after };
}
