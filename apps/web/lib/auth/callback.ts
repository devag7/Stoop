/**
 * What `/auth/callback` shows when a link brought somebody back without a
 * session to go on with.
 *
 * Every email link from the sign-in server lands on that one page, and under
 * PKCE only the browser that asked for the link holds the other half of the
 * exchange. Opened anywhere else, the link still did its work on the server
 * (an address confirmed, an address changed) or did nothing it can finish
 * (a sign-in, a password reset). Which of those it was is the `flow` the app
 * put in the link when it asked for it, so the page can say the right thing
 * instead of "you're confirmed" to everyone.
 */

export const CALLBACK_FLOWS = [
  'signup',
  'signin',
  'magiclink',
  'recovery',
  'email_change',
] as const;
export type CallbackFlow = (typeof CALLBACK_FLOWS)[number];

export function parseFlow(raw: string | null | undefined): CallbackFlow {
  return (CALLBACK_FLOWS as readonly string[]).includes(raw ?? '')
    ? (raw as CallbackFlow)
    : 'signup';
}

export interface CallbackOutcome {
  title: string;
  body: string;
  action: { label: string; href: string };
}

export function callbackOutcome(input: {
  flow: CallbackFlow;
  /** GoTrue's `message`: set on the first of the two address-change links. */
  message: string | null;
  /** Already checked to be a same-site path. */
  next: string;
}): CallbackOutcome {
  const signIn = { label: 'Sign in', href: `/sign-in?next=${encodeURIComponent(input.next)}` };

  switch (input.flow) {
    case 'email_change':
      if (input.message) {
        return {
          title: 'One more link',
          body: 'That address is confirmed. Now open the link we sent to your other address to finish the change.',
          action: { label: 'Back to Stoop', href: input.next },
        };
      }
      return {
        title: 'Address changed',
        body: 'Your new email address is confirmed. Use it to sign in from now on.',
        action: signIn,
      };
    case 'magiclink':
      return {
        title: 'Open it where you asked',
        body: 'A sign-in link works only in the browser you asked for it from. Sign in here, or ask for a new link.',
        action: signIn,
      };
    case 'recovery':
      return {
        title: 'Open it where you asked',
        body: 'A reset link works only in the browser you asked for it from. Ask for a new one here.',
        action: { label: 'Send a new link', href: '/forgot-password' },
      };
    case 'signin':
      return {
        title: 'Sign in to continue',
        body: 'That sign-in did not finish. Try again.',
        action: signIn,
      };
    case 'signup':
      return {
        title: "You're confirmed",
        body: 'Your email address is confirmed. Sign in to continue.',
        action: signIn,
      };
  }
}
