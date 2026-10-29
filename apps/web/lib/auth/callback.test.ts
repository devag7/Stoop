import { describe, expect, it } from 'vitest';

import { callbackOutcome, parseFlow } from './callback';

describe('what a link says when it comes back without a session', () => {
  const next = '/w/acme';

  it('confirms a sign-up, as it always has', () => {
    const outcome = callbackOutcome({ flow: 'signup', message: null, next });
    expect(outcome.title).toBe("You're confirmed");
    expect(outcome.action.href).toBe('/sign-in?next=%2Fw%2Facme');
  });

  it('does not tell somebody with a reset link that they are confirmed', () => {
    const outcome = callbackOutcome({ flow: 'recovery', message: null, next });
    expect(outcome.body).toMatch(/browser you asked/);
    expect(outcome.action.href).toBe('/forgot-password');
  });

  it('explains a sign-in link opened in another browser', () => {
    expect(callbackOutcome({ flow: 'magiclink', message: null, next }).body).toMatch(
      /browser you asked/,
    );
  });

  it('asks for the second link of an address change, then confirms it', () => {
    const first = callbackOutcome({
      flow: 'email_change',
      message: 'Confirmation link accepted',
      next,
    });
    expect(first.body).toMatch(/other address/);
    expect(callbackOutcome({ flow: 'email_change', message: null, next }).title).toBe(
      'Address changed',
    );
  });

  it('reads only flows it knows, and treats anything else as a sign-up', () => {
    expect(parseFlow('recovery')).toBe('recovery');
    expect(parseFlow('admin')).toBe('signup');
    expect(parseFlow(null)).toBe('signup');
  });
});
