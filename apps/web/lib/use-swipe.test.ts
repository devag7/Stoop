import { describe, expect, it } from 'vitest';
import { SWIPE_DISTANCE, swipeDirection } from './use-swipe';

describe('swipeDirection', () => {
  it('reads a long slow drag along its main axis', () => {
    expect(swipeDirection(-SWIPE_DISTANCE, 5, 800)).toBe('left');
    expect(swipeDirection(SWIPE_DISTANCE + 10, -8, 800)).toBe('right');
    expect(swipeDirection(4, SWIPE_DISTANCE, 800)).toBe('down');
    expect(swipeDirection(-4, -SWIPE_DISTANCE, 800)).toBe('up');
  });

  it('counts a short quick flick, not a short slow drag', () => {
    expect(swipeDirection(-30, 0, 40)).toBe('left');
    expect(swipeDirection(-30, 0, 400)).toBeNull();
    expect(swipeDirection(-10, 0, 5)).toBeNull();
  });

  it('keeps the axis the gesture started on', () => {
    // Started as a scroll, drifted sideways: still a vertical gesture, and
    // too short vertically to count.
    expect(swipeDirection(90, 20, 600, 'y')).toBeNull();
    expect(swipeDirection(90, 20, 600, 'x')).toBe('right');
  });
});
