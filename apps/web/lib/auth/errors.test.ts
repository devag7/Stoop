import { describe, expect, it } from 'vitest';

import { authErrorMessage } from './errors';

describe('authErrorMessage', () => {
  it('says something a person understands for the codes GoTrue sends', () => {
    expect(authErrorMessage({ code: 'invalid_credentials' })).toMatch(/do not match/);
    expect(authErrorMessage({ code: 'email_not_confirmed' })).toMatch(/confirm your address/);
    expect(authErrorMessage({ code: 'signup_disabled' })).toMatch(/invite you/);
    expect(authErrorMessage({ code: 'over_email_send_rate_limit' })).toMatch(/Too many/);
  });

  it('falls back on the status, then the message', () => {
    expect(authErrorMessage({ status: 429 })).toMatch(/Too many/);
    expect(authErrorMessage({ status: 502 })).toMatch(/not answering/);
    expect(authErrorMessage({ message: 'Something specific' })).toBe('Something specific');
    expect(authErrorMessage(null)).toBe('');
  });
});
