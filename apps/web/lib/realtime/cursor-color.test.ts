import { describe, expect, it } from 'vitest';
import { cursorColorFor } from './cursor-color';

describe('cursorColorFor', () => {
  it('gives the same person the same colour every time', () => {
    expect(cursorColorFor('user-1')).toBe(cursorColorFor('user-1'));
  });

  it('always returns a hex colour, even for an empty id', () => {
    for (const id of ['', 'anonymous', 'a-very-long-user-id-'.repeat(20)]) {
      expect(cursorColorFor(id)).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it('spreads people across the palette rather than collapsing to one hue', () => {
    const seen = new Set(Array.from({ length: 60 }, (_, i) => cursorColorFor(`user-${i}`)));
    expect(seen.size).toBeGreaterThan(3);
  });
});
