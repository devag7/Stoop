/**
 * Whether a session came from a password-reset link, recently.
 *
 * `/reset-password` sets a new password without asking for the current one,
 * which is the point of a reset. Shown to any signed-in session, it would be a
 * way round Profile asking for the current password. GoTrue marks a session
 * started from a reset link with `amr: [{ method: 'recovery' }]` in its access
 * token, kept across refreshes, so the page offers its form only for those, and
 * only within the link's hour.
 *
 * The screens' rule, not the server's: GoTrue itself lets any session change
 * its password. What this stops is somebody at an unlocked laptop.
 */

const RECOVERY_WINDOW_SECONDS = 60 * 60;

export function isRecoverySession(
  accessToken: string | null | undefined,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  const payload = accessToken?.split('.')[1];
  if (!payload) return false;
  try {
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='))) as {
      amr?: { method?: unknown; timestamp?: unknown }[];
    };
    return (claims.amr ?? []).some(
      (entry) =>
        entry.method === 'recovery' &&
        typeof entry.timestamp === 'number' &&
        nowSeconds - entry.timestamp <= RECOVERY_WINDOW_SECONDS,
    );
  } catch {
    return false;
  }
}
