import { describe, expect, it } from 'vitest';

import { authErrorMessage, needsConfirmation } from './errors';

describe('authErrorMessage', () => {
  it('says something a person understands for the codes GoTrue sends', () => {
    expect(authErrorMessage({ code: 'invalid_credentials' })).toMatch(/do not match/);
    expect(authErrorMessage({ code: 'email_not_confirmed' })).toMatch(/confirm your address/);
    expect(authErrorMessage({ code: 'signup_disabled' })).toMatch(/invite you/);
    expect(authErrorMessage({ code: 'over_request_rate_limit' })).toMatch(/Too many/);
    // GoTrue sends one email per address per minute: say that, not "too many".
    expect(authErrorMessage({ code: 'over_email_send_rate_limit' })).toMatch(/Wait a minute/);
    expect(authErrorMessage({ code: 'same_password' })).toMatch(/different from your current/);
  });

  it('falls back on the status, then the message', () => {
    expect(authErrorMessage({ status: 429 })).toMatch(/Too many/);
    expect(authErrorMessage({ status: 502 })).toMatch(/not answering/);
    expect(authErrorMessage({ message: 'Something specific' })).toBe('Something specific');
    expect(authErrorMessage(null)).toBe('');
  });
});

describe('needsConfirmation', () => {
  it('is true only for an account that never confirmed its address', () => {
    expect(needsConfirmation({ code: 'email_not_confirmed' })).toBe(true);
    expect(needsConfirmation({ code: 'invalid_credentials' })).toBe(false);
    expect(needsConfirmation({ status: 400 })).toBe(false);
    expect(needsConfirmation(null)).toBe(false);
  });
});
