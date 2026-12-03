import { describe, expect, it } from 'vitest';
import { failureReason } from './failure';

function answered(message: string, httpStatus = 409) {
  return Object.assign(new Error(message), { data: { httpStatus } });
}

describe('failureReason', () => {
  it("shows the server's own words", () => {
    expect(failureReason(answered('Join the channel before posting in it.'))).toBe(
      'Join the channel before posting in it.',
    );
  });

  it('ends a bare message with a full stop', () => {
    expect(failureReason(answered('Not found', 404))).toBe('Not found.');
  });

  it('blames the connection when no answer came back', () => {
    expect(failureReason(new TypeError('Failed to fetch'))).toBe(
      'Check your connection and try again.',
    );
    expect(failureReason(Object.assign(new Error('Failed to fetch'), { data: null }))).toBe(
      'Check your connection and try again.',
    );
  });

  it('never returns nothing', () => {
    expect(failureReason(undefined)).toBe('Check your connection and try again.');
    expect(failureReason(answered(''))).toBe('Check your connection and try again.');
  });
});
