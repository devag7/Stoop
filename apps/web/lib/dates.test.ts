import { describe, expect, it } from 'vitest';

import { relativeTime } from './dates';

const NOW = new Date('2026-10-26T12:00:00Z');
const at = (ms: number) => new Date(NOW.getTime() + ms);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe('relativeTime', () => {
  it('says "now" for anything under a minute, either way', () => {
    expect(relativeTime(at(30_000), NOW)).toBe('now');
    expect(relativeTime(at(-30_000), NOW)).toBe('now');
  });

  it('picks the largest unit that is still a whole one', () => {
    // "in 2 hours", not "in 120 minutes" — and the past reads as the past.
    expect(relativeTime(at(2 * HOUR), NOW)).toMatch(/2 hours/);
    expect(relativeTime(at(-3 * DAY), NOW)).toMatch(/3 days ago/);
    expect(relativeTime(at(5 * MINUTE), NOW)).toMatch(/5 minutes/);
  });

  it('rounds rather than truncating, so 90 minutes is "2 hours"', () => {
    expect(relativeTime(at(90 * MINUTE), NOW)).toMatch(/2 hours/);
  });
});
