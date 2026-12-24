/** What a sign-in call reports when it fails: GoTrue's error code and message. */
export interface AuthFailure {
  code?: string | undefined;
  message?: string | undefined;
  status?: number | undefined;
}

/**
 * Whether a failed sign-in is an account that never confirmed its address,
 * so the sign-in screen can offer to send the confirmation email again.
 */
export function needsConfirmation(error: AuthFailure | null): boolean {
  return error?.code === 'email_not_confirmed';
}

/**
 * Turn a sign-in failure into something worth showing a person.
 *
 * GoTrue answers with machine codes (`invalid_credentials`, `weak_password`).
 * Left alone they read as a crash in the middle of a form rather than an
 * answer, and some of its messages name internals nobody signing in cares
 * about.
 */
export function authErrorMessage(error: AuthFailure | null): string {
  if (!error) return '';

  switch (error.code) {
    case 'invalid_credentials':
      return 'That email and password do not match an account.';
    case 'email_not_confirmed':
      return 'Check your email and confirm your address before signing in.';
    case 'user_already_exists':
    case 'email_exists':
      return 'An account with that email already exists. Sign in instead.';
    case 'weak_password':
      return 'Passwords need to be at least 12 characters.';
    case 'signup_disabled':
      return 'This install is not taking new accounts. Ask an admin to invite you.';
    case 'same_password':
      return 'Choose a password different from your current one.';
    case 'over_email_send_rate_limit':
      // One email per address per minute, whatever it was for.
      return 'We just sent you an email. Wait a minute before asking for another.';
    case 'over_request_rate_limit':
      return 'Too many attempts. Wait a minute and try again.';
    case 'otp_expired':
    case 'flow_state_expired':
      return 'That link has expired. Ask for a new one.';
    case 'email_address_invalid':
      return 'That email address is not valid.';
  }
  if (error.status === 429) return 'Too many attempts. Wait a minute and try again.';
  if (error.status !== undefined && error.status >= 500) {
    return 'Sign-in is not answering. Try again in a moment.';
  }
  return error.message || 'Something went wrong. Try again.';
}
