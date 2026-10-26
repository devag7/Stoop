/**
 * Times as people say them.
 */

/**
 * "in 2 hours", "3 days ago".
 *
 * `Intl.RelativeTimeFormat` rather than a hand-rolled ladder, so the phrasing
 * is right in every locale the browser knows and nobody has to maintain a table
 * of plural rules. The unit is chosen by size, largest that still reads as a
 * whole number — "in 90 minutes" is worse than "in 2 hours" for a reminder, and
 * "in 0 days" is worse than either.
 */
const RELATIVE_UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ['year', 365 * 24 * 60 * 60 * 1000],
  ['month', 30 * 24 * 60 * 60 * 1000],
  ['week', 7 * 24 * 60 * 60 * 1000],
  ['day', 24 * 60 * 60 * 1000],
  ['hour', 60 * 60 * 1000],
  ['minute', 60 * 1000],
];

export function relativeTime(target: Date, now: Date = new Date()): string {
  const difference = target.getTime() - now.getTime();
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

  for (const [unit, size] of RELATIVE_UNITS) {
    if (Math.abs(difference) >= size) {
      return format.format(Math.round(difference / size), unit);
    }
  }

  // Under a minute in either direction. "in 0 minutes" is not a thing anybody
  // says, and rounding it to "now" is what a person would have written.
  return 'now';
}
