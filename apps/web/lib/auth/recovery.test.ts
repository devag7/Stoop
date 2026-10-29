import { describe, expect, it } from 'vitest';

import { isRecoverySession } from './recovery';

const token = (claims: Record<string, unknown>) =>
  `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
const NOW = 1_800_000_000;

describe('a session from a reset link', () => {
  it('is recognised for the link’s hour', () => {
    const recovered = token({ amr: [{ method: 'recovery', timestamp: NOW - 600 }] });
    expect(isRecoverySession(recovered, NOW)).toBe(true);
    expect(isRecoverySession(recovered, NOW + 3600)).toBe(false);
  });

  it('is not a password sign-in, nor anything unreadable', () => {
    expect(isRecoverySession(token({ amr: [{ method: 'password', timestamp: NOW }] }), NOW)).toBe(
      false,
    );
    expect(isRecoverySession(token({}), NOW)).toBe(false);
    expect(isRecoverySession('not-a-token', NOW)).toBe(false);
    expect(isRecoverySession(null, NOW)).toBe(false);
  });
});
