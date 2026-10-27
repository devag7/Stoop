import { describe, expect, it } from 'vitest';

import { formatPrice, perPersonMonthly, savingAgainstSlack } from './marketing';

describe('prices on the public pages', () => {
  it('prints whole amounts without decimals', () => {
    expect(formatPrice(4_00, 'USD')).toBe('$4');
    expect(formatPrice(349_00, 'INR')).toBe('₹349');
  });

  it('keeps cents when there are any', () => {
    expect(formatPrice(3_20, 'USD')).toBe('$3.20');
  });

  it('matches the plan catalogue: Pro $4 / ₹349, Business $8 / ₹699 a month', () => {
    expect(perPersonMonthly('pro', 'USD', false)).toBe('$4');
    expect(perPersonMonthly('pro', 'INR', false)).toBe('₹349');
    expect(perPersonMonthly('business', 'USD', false)).toBe('$8');
    expect(perPersonMonthly('business', 'INR', false)).toBe('₹699');
  });

  it('shows the yearly price as its monthly equivalent, 20% less', () => {
    expect(perPersonMonthly('pro', 'USD', true)).toBe('$3.20');
    expect(perPersonMonthly('business', 'USD', true)).toBe('$6.40');
  });
});

describe('savingAgainstSlack', () => {
  it("is the share of Slack's monthly price that Stoop saves, in whole percent", () => {
    // $4 against $8.75, and $8 against $18.
    expect(savingAgainstSlack('pro')).toBe(54);
    expect(savingAgainstSlack('business')).toBe(56);
  });
});
