import { describe, expect, it } from 'vitest';

import { describeReminder, reminderPresets, toLocalInputValue } from './reminders';

// 2026-09-25 is a Friday. Built from parts so the test is in local time whatever the runner's zone.
const FRIDAY_4PM = new Date(2026, 8, 25, 16, 0, 0);

function preset(now: Date, id: string) {
  const found = reminderPresets(now).find((p) => p.id === id);
  if (!found) throw new Error(`no preset ${id}`);
  return found.at;
}

describe('reminder presets', () => {
  it('offers the five stock options in order', () => {
    expect(reminderPresets(FRIDAY_4PM).map((p) => p.id)).toEqual([
      'in20',
      'in1h',
      'in3h',
      'tomorrow',
      'nextWeek',
    ]);
  });

  it('counts relative options from now', () => {
    expect(preset(FRIDAY_4PM, 'in20').getTime() - FRIDAY_4PM.getTime()).toBe(20 * 60_000);
    expect(preset(FRIDAY_4PM, 'in3h').getTime() - FRIDAY_4PM.getTime()).toBe(180 * 60_000);
  });

  it('makes "tomorrow" tomorrow morning, not twenty-four hours from now', () => {
    const late = new Date(2026, 8, 25, 23, 30, 0);
    const at = preset(late, 'tomorrow');
    expect([at.getDate(), at.getHours(), at.getMinutes()]).toEqual([26, 9, 0]);
  });

  it('makes "next week" the coming Monday at nine', () => {
    const at = preset(FRIDAY_4PM, 'nextWeek');
    expect([at.getDay(), at.getDate(), at.getHours()]).toEqual([1, 28, 9]);
  });

  it('never means today when asked on a Monday', () => {
    const monday = new Date(2026, 8, 28, 10, 0, 0);
    const at = preset(monday, 'nextWeek');
    expect([at.getDay(), at.getDate()]).toEqual([1, 5]); // Oct 5
  });

  it('is always in the future', () => {
    for (const now of [
      FRIDAY_4PM,
      new Date(2026, 8, 25, 2, 0, 0),
      new Date(2026, 11, 31, 23, 59, 0),
    ]) {
      for (const { at } of reminderPresets(now))
        expect(at.getTime()).toBeGreaterThan(now.getTime());
    }
  });
});

describe('describeReminder', () => {
  it('gives just a time for later today', () => {
    const at = new Date(2026, 8, 25, 18, 30, 0);
    expect(describeReminder(at, FRIDAY_4PM)).toBe(
      at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
    );
  });

  it('says "tomorrow" for the next calendar day, even a few hours away', () => {
    const now = new Date(2026, 8, 25, 23, 0, 0);
    const at = new Date(2026, 8, 26, 1, 0, 0);
    expect(describeReminder(at, now)).toMatch(/^tomorrow at /);
  });

  it('names the date for anything further out', () => {
    expect(describeReminder(new Date(2026, 8, 28, 9, 0, 0), FRIDAY_4PM)).toMatch(/Sep 28 at /);
  });
});

describe('toLocalInputValue', () => {
  it('formats local time for datetime-local inputs, zero-padded', () => {
    expect(toLocalInputValue(new Date(2026, 0, 5, 7, 4, 0))).toBe('2026-01-05T07:04');
  });
});
