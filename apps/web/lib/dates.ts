/**
 * Calendar dates, which are not timestamps.
 *
 * `start_date` and `target_date` are Postgres `date` columns. A date is a day on
 * a calendar — "the 3rd of March" — and has no instant, no zone and no duration.
 * A timestamp is a point in time. Treating one as the other is the single most
 * common bug in software that shows a calendar, and it is invisible to whoever
 * writes it, because it only misbehaves for people in other time zones.
 *
 * ## What goes wrong
 *
 * `new Date('2026-03-03')` parses as **midnight UTC**. Ask it for the local day
 * in any zone west of Greenwich and it answers the 2nd. A due date set by
 * someone in Berlin renders one day early for their colleague in New York, on
 * every screen, for as long as nobody looks closely.
 *
 * So nothing here ever converts a calendar date to a `Date` and back. Days are
 * compared and formatted as `YYYY-MM-DD` strings, which is the shape the
 * database uses and the one the user meant.
 */

/** A calendar day, `YYYY-MM-DD`. The same string the database stores. */
export type CalendarDate = string;

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isCalendarDate(value: unknown): value is CalendarDate {
  return typeof value === 'string' && ISO_DAY.test(value);
}

/**
 * Today, where the person reading is.
 *
 * The one place a real clock is allowed in, and it reads the *local* day
 * deliberately: "today" on a calendar is the day it is for the reader, not the
 * day it is in UTC.
 */
export function today(now: Date = new Date()): CalendarDate {
  return toCalendarDate(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

export function toCalendarDate(year: number, month: number, day: number): CalendarDate {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export interface DayParts {
  year: number;
  month: number;
  day: number;
}

export function parts(date: CalendarDate): DayParts {
  const match = ISO_DAY.exec(date);
  if (!match) throw new Error(`dates: "${date}" is not a calendar date.`);
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

/**
 * Days between two calendar dates.
 *
 * Uses `Date.UTC` internally and never local time: UTC has no daylight saving,
 * so every day is exactly 24 hours and the arithmetic is exact. Doing this in
 * local time gives 23 or 25 hours twice a year, and a timeline that is one pixel
 * short every spring.
 */
export function daysBetween(from: CalendarDate, to: CalendarDate): number {
  const a = parts(from);
  const b = parts(to);
  const ms = Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day);
  return Math.round(ms / 86_400_000);
}

export function addDays(date: CalendarDate, days: number): CalendarDate {
  const { year, month, day } = parts(date);
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return toCalendarDate(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate());
}

/** Calendar dates sort correctly as strings, which is why they are strings. */
export function compare(a: CalendarDate, b: CalendarDate): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/* -------------------------------------------------------------------------- */
/*  Month grids                                                                */
/* -------------------------------------------------------------------------- */

export interface MonthGrid {
  year: number;
  month: number;
  /** Six weeks of seven days, always. */
  weeks: CalendarDate[][];
}

/**
 * The days a month grid shows, including the neighbours that fill the corners.
 *
 * Always six rows. A month can span four to six weeks depending on where it
 * starts, and a grid that changes height as you page through the year makes the
 * whole page jump — the buttons under it move, and a click lands on the wrong
 * one. Fixed height costs a row of grey days in February and is worth it.
 *
 * Weeks start on Monday. Not a preference: a sprint week is a working week
 * everywhere this product is used, and Saturday and Sunday belong together at
 * the end of it rather than split across two rows.
 */
export function monthGrid(year: number, month: number): MonthGrid {
  const first = new Date(Date.UTC(year, month - 1, 1));
  // `getUTCDay()` is 0 for Sunday; shift so Monday is 0.
  const leading = (first.getUTCDay() + 6) % 7;

  const start = addDays(toCalendarDate(year, month, 1), -leading);
  const weeks: CalendarDate[][] = [];

  for (let week = 0; week < 6; week++) {
    const days: CalendarDate[] = [];
    for (let day = 0; day < 7; day++) days.push(addDays(start, week * 7 + day));
    weeks.push(days);
  }

  return { year, month, weeks };
}

export function isInMonth(date: CalendarDate, year: number, month: number): boolean {
  const { year: y, month: m } = parts(date);
  return y === year && m === month;
}

/* -------------------------------------------------------------------------- */
/*  Formatting                                                                 */
/* -------------------------------------------------------------------------- */

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export function monthName(month: number): string {
  return MONTH_NAMES[month - 1] ?? '';
}

/**
 * A calendar date, spelled out.
 *
 * Built from the parts rather than handed to `toLocaleDateString`, which takes a
 * `Date` and would drag the zone problem back in through the front door.
 */
export function formatDay(date: CalendarDate): string {
  const { year, month, day } = parts(date);
  return `${day} ${monthName(month)} ${year}`;
}

/* -------------------------------------------------------------------------- */
/*  Relative time                                                              */
/* -------------------------------------------------------------------------- */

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
