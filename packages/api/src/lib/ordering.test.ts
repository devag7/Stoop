import { describe, expect, it } from 'vitest';
import {
  ORDER_STEP,
  append,
  between,
  needsRebalance,
  positionForIndex,
  rebalance,
} from './ordering.js';

describe('between', () => {
  it('seeds an empty list', () => {
    expect(between(null, null)).toBe(ORDER_STEP);
  });

  it('prepends below the current first item', () => {
    expect(between(null, 1024)).toBeLessThan(1024);
  });

  it('appends above the current last item', () => {
    expect(between(1024, null)).toBeGreaterThan(1024);
  });

  it('lands strictly between two neighbours', () => {
    const result = between(1024, 2048);
    expect(result).toBeGreaterThan(1024);
    expect(result).toBeLessThan(2048);
  });
});

describe('repeated subdivision', () => {
  it('keeps ordering stable across many drops into the same gap', () => {
    // The property that matters: every insert stays strictly ordered. Once it
    // stops being able to, needsRebalance must be telling us so.
    let before = 0;
    const after = ORDER_STEP;

    for (let i = 0; i < 40; i++) {
      const next = between(before, after);
      expect(next).toBeGreaterThan(before);
      expect(next).toBeLessThan(after);
      before = next;
    }
  });

  it('flags exhaustion before values collide', () => {
    let before = 0;
    const after = ORDER_STEP;
    let flagged = false;

    for (let i = 0; i < 200; i++) {
      if (needsRebalance(before, after)) {
        flagged = true;
        break;
      }
      const next = between(before, after);
      // If this ever fails, precision ran out without us noticing — the exact
      // silent corruption this guard exists to prevent.
      expect(next).toBeGreaterThan(before);
      before = next;
    }

    expect(flagged).toBe(true);
  });

  it('does not flag a healthy gap', () => {
    expect(needsRebalance(1024, 2048)).toBe(false);
  });

  it('does not flag an open end', () => {
    expect(needsRebalance(null, 1024)).toBe(false);
    expect(needsRebalance(1024, null)).toBe(false);
  });
});

describe('rebalance', () => {
  it('produces evenly spaced ascending positions', () => {
    const positions = rebalance(4);
    expect(positions).toEqual([1024, 2048, 3072, 4096]);
  });

  it('handles an empty column', () => {
    expect(rebalance(0)).toEqual([]);
  });
});

describe('positionForIndex', () => {
  const siblings = [{ sortOrder: 1024 }, { sortOrder: 2048 }, { sortOrder: 3072 }];

  it('places at the top', () => {
    expect(positionForIndex(siblings, 0).sortOrder).toBeLessThan(1024);
  });

  it('places in the middle', () => {
    const { sortOrder } = positionForIndex(siblings, 1);
    expect(sortOrder).toBeGreaterThan(1024);
    expect(sortOrder).toBeLessThan(2048);
  });

  it('places at the bottom', () => {
    expect(positionForIndex(siblings, 3).sortOrder).toBeGreaterThan(3072);
  });

  it('clamps an index past the end rather than producing a bad position', () => {
    // A client with a stale board can ask for slot 99. It should land last,
    // not corrupt the column.
    expect(positionForIndex(siblings, 99).sortOrder).toBeGreaterThan(3072);
  });

  it('clamps a negative index', () => {
    expect(positionForIndex(siblings, -5).sortOrder).toBeLessThan(1024);
  });

  it('seeds an empty column', () => {
    expect(positionForIndex([], 0).sortOrder).toBe(ORDER_STEP);
  });
});

describe('append', () => {
  it('seeds an empty list', () => {
    expect(append(null)).toBe(ORDER_STEP);
  });

  it('steps past the current maximum', () => {
    expect(append(5000)).toBe(5000 + ORDER_STEP);
  });
});
