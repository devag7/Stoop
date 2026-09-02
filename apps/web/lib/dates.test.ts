import { describe, expect, it } from 'vitest';

import { addDays, daysBetween, formatDay, isInMonth, monthGrid, parts, today } from './dates';

/**
 * Calendar dates.
 *
 * Almost every test here is really about time zones, because that is the only
 * way this code can be wrong. The arithmetic is trivial; the trap is that
 * `new Date('2026-03-03')` is midnight UTC, so anyone west of Greenwich reading
 * it as a local day gets the 2nd — and the bug is invisible to whoever wrote it,
 * because it behaves correctly in their zone.
 */

describe('parsing', () => {
  it('reads a calendar date as the day it says', () => {
    expect(parts('2026-03-03')).toEqual({ year: 2026, month: 3, day: 3 });
  });

  it('refuses anything that is not one', () => {
    for (const value of ['', '2026-3-3', '2026-03-03T00:00:00Z', 'tomorrow']) {
      expect(() => parts(value), value).toThrow();
    }
  });
});

describe('arithmetic', () => {
  it('counts the days between two dates', () => {
    expect(daysBetween('2026-03-01', '2026-03-08')).toBe(7);
    expect(daysBetween('2026-03-08', '2026-03-01')).toBe(-7);
    expect(daysBetween('2026-03-01', '2026-03-01')).toBe(0);
  });

  it('counts across a daylight saving change exactly', () => {
    // The reason the arithmetic runs in UTC. In a zone that springs forward,
    // one of these days is 23 hours long; dividing elapsed local milliseconds by
    // 86,400,000 would give 6.96 days and round to the wrong answer for a
    // timeline that has to line up with a grid.
    expect(daysBetween('2026-03-25', '2026-04-01')).toBe(7);
    expect(daysBetween('2026-10-21', '2026-10-28')).toBe(7);
  });

  it('counts across a leap day', () => {
    expect(daysBetween('2028-02-28', '2028-03-01')).toBe(2);
    expect(daysBetween('2027-02-28', '2027-03-01')).toBe(1);
  });

  it('adds days across month and year boundaries', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
  });
});

describe('today', () => {
  it('is the reader’s day, not UTC’s', () => {
    // Late evening in New York is already tomorrow in UTC. A calendar that
    // highlighted the UTC day would put "today" on the wrong square for a third
    // of the world for several hours every day.
    const lateInNewYork = new Date(2026, 2, 3, 21, 30); // local 3 March, 21:30
    expect(today(lateInNewYork)).toBe('2026-03-03');
  });
});

describe('month grids', () => {
  it('always has six weeks', () => {
    // A grid that changes height as you page through the year makes the buttons
    // beneath it move, and a click land on the wrong one.
    for (const [year, month] of [
      [2026, 2],
      [2026, 3],
      [2026, 8],
      [2027, 2],
      [2028, 2],
    ] as const) {
      const grid = monthGrid(year, month);
      expect(grid.weeks, `${year}-${month}`).toHaveLength(6);
      for (const week of grid.weeks) expect(week).toHaveLength(7);
    }
  });

  it('starts each week on Monday', () => {
    const grid = monthGrid(2026, 3);
    // 1 March 2026 is a Sunday, so the first row runs from Monday 23 February.
    expect(grid.weeks[0]?.[0]).toBe('2026-02-23');
    expect(grid.weeks[0]?.[6]).toBe('2026-03-01');
  });

  it('runs without a gap from the first square to the last', () => {
    const grid = monthGrid(2026, 3);
    const flat = grid.weeks.flat();

    for (let i = 1; i < flat.length; i++) {
      expect(daysBetween(flat[i - 1] as string, flat[i] as string), `${flat[i]}`).toBe(1);
    }
  });

  it('knows which squares belong to the month being shown', () => {
    const grid = monthGrid(2026, 3);
    expect(isInMonth(grid.weeks[0]?.[0] as string, 2026, 3)).toBe(false);
    expect(isInMonth('2026-03-15', 2026, 3)).toBe(true);
  });

  it('covers a month that begins on a Monday', () => {
    // The case where there is nothing to lead in with, and an off-by-one shows
    // as a whole blank week at the top.
    const grid = monthGrid(2026, 6); // 1 June 2026 is a Monday
    expect(grid.weeks[0]?.[0]).toBe('2026-06-01');
  });
});

describe('formatting', () => {
  it('spells out the day it was given', () => {
    expect(formatDay('2026-03-03')).toBe('3 March 2026');
  });
});
