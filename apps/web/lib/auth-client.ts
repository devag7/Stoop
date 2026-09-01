'use client';

import { createAuthClient } from 'better-auth/react';

/**
 * The browser's view of authentication.
 *
 * Always same-origin: the session cookie is HttpOnly and SameSite, so it rides
 * along without CORS and is never readable from JavaScript. In development the
 * web app runs on a different port from the API, and the rewrite in
 * `next.config.ts` forwards `/api/*` — which is why this stays a relative path
 * rather than pointing at the API origin directly.
 */
export const authClient = createAuthClient({
  basePath: '/api/auth',
});

export const { signIn, signUp, signOut, useSession } = authClient;

/**
 * Turn an auth failure into something worth showing a person.
 *
 * better-auth returns machine codes. Left alone they surface as
 * "INVALID_EMAIL_OR_PASSWORD" in the middle of a form, which reads as a crash
 * rather than an answer.
 */
export function authErrorMessage(error: { code?: string; message?: string } | null): string {
  if (!error) return '';

  switch (error.code) {
    case 'INVALID_EMAIL_OR_PASSWORD':
      return 'That email and password do not match an account.';
    case 'USER_ALREADY_EXISTS':
      return 'An account with that email already exists. Sign in instead.';
    case 'EMAIL_NOT_VERIFIED':
      return 'Check your email and confirm your address before signing in.';
    case 'PASSWORD_TOO_SHORT':
      return 'Passwords need to be at least 12 characters.';
    case 'SIGN_UP_DISABLED':
      return 'This instance is not accepting new accounts. Ask an admin to invite you.';
    default:
      return error.message || 'Something went wrong. Try again.';
  }
}
