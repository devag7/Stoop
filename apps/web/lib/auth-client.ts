'use client';

import { trpc } from '@/lib/trpc';
import { createBrowserClient } from '@supabase/ssr';
import type { Session, SupabaseClient } from '@supabase/supabase-js';
import { useQuery } from '@tanstack/react-query';
import {
  type ReactNode,
  createContext,
  createElement,
  useContext,
  useEffect,
  useState,
} from 'react';

import type { CallbackFlow } from './auth/callback';
import type { AuthConfig } from './auth/config';
import { type AuthFailure, authErrorMessage } from './auth/errors';
import { safeNextPath } from './auth/next-path';

export { authErrorMessage, type AuthFailure };

/**
 * The browser's view of signing in: Supabase Auth (GoTrue).
 *
 * The session lives in a cookie, `sb-stoop-auth-token`, written by
 * `@supabase/ssr`, which the API reads and verifies on every request
 * (`packages/auth/src/supabase.ts`). The name is fixed rather than derived from
 * the project URL, so the server never has to work it out; the two must match.
 *
 * Self-hosted, GoTrue is reached at this site's own address (`/auth/v1`,
 * proxied by the API process), so the URL is the page's origin. Hosted, the
 * root layout hands over the project URL and publishable key at request time
 * (`AuthConfig`), never baked into the build.
 *
 * The cookie is readable by scripts, as `@supabase/ssr` requires; access
 * tokens last an hour, and sign-out reaches open sockets at once.
 */
export const STOOP_AUTH_COOKIE = 'sb-stoop-auth-token';

/** GoTrue alone checks no key; supabase-js insists on one. */
const SELF_HOSTED_KEY = 'self-hosted';

let config: AuthConfig = { url: null, key: null };
let client: SupabaseClient | null = null;
let ready: Promise<Session | null> | null = null;

function authUrl(): string {
  return (config.url ?? window.location.origin).replace(/\/+$/, '');
}

/**
 * Whether people sign in through a Supabase project (the hosted edition)
 * rather than through this install's own `/auth/v1`. Set by `AuthProvider`
 * before any child renders.
 */
export function signsInThroughSupabase(): boolean {
  return config.url !== null;
}

/** The one client. Browser only. */
export function supabase(): SupabaseClient {
  if (!client) {
    client = createBrowserClient(authUrl(), config.key ?? SELF_HOSTED_KEY, {
      cookieOptions: {
        name: STOOP_AUTH_COOKIE,
        secure: window.location.protocol === 'https:',
      },
      isSingleton: false,
    });
  }
  return client;
}

/**
 * Resolves once the session cookie has been read, and refreshed if its access
 * token had expired. API calls wait for it, so somebody coming back after an
 * hour is not answered "sign in" by the first request of the page.
 */
export function whenAuthReady(): Promise<Session | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  ready ??= supabase()
    .auth.getSession()
    .then(({ data }) => data.session)
    .catch(() => null);
  return ready;
}

interface AuthState {
  session: Session | null;
  ready: boolean;
}

const AuthContext = createContext<AuthState>({ session: null, ready: false });

/**
 * The raw sign-in session, for the few screens that need more than
 * `useSession`'s shape: Profile reads the pending address change and whether
 * the account has a password at all.
 */
export function useAuthSession(): AuthState {
  return useContext(AuthContext);
}

/**
 * Whether the account can sign in with a password. One made through GitHub
 * or Google has none until it sets one, so there is no current password to
 * ask for.
 */
export function hasPassword(session: Session | null): boolean {
  return Boolean(session?.user.identities?.some((identity) => identity.provider === 'email'));
}

/** Holds the session for the page, and follows sign-in, refresh and sign-out. */
export function AuthProvider({
  config: given,
  children,
}: { config: AuthConfig; children: ReactNode }) {
  // Before anything creates the client. The same values on every render.
  config = given;
  const [state, setState] = useState<AuthState>({ session: null, ready: false });

  useEffect(() => {
    let alive = true;
    whenAuthReady().then((session) => {
      if (alive) setState({ session, ready: true });
    });
    const { data } = supabase().auth.onAuthStateChange((_event, session) => {
      if (alive) setState({ session, ready: true });
    });
    return () => {
      alive = false;
      data.subscription.unsubscribe();
    };
  }, []);

  return createElement(AuthContext.Provider, { value: state }, children);
}

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  image: string | null;
}

/**
 * Who is signed in, in the shape the app's components read.
 *
 * The id and address come from the session; the name and picture from the
 * Stoop profile, which is what the person edits in Settings.
 */
export function useSession(): { data: { user: SessionUser } | null; isPending: boolean } {
  const { session, ready } = useContext(AuthContext);
  const me = trpc.user.me.useQuery(undefined, { enabled: Boolean(session), staleTime: 60_000 });

  if (!ready) return { data: null, isPending: true };
  if (!session) return { data: null, isPending: false };

  const metadataName = session.user.user_metadata?.name;
  const email = me.data?.email ?? session.user.email ?? '';
  return {
    data: {
      user: {
        id: session.user.id,
        email,
        name:
          me.data?.name ??
          (typeof metadataName === 'string' && metadataName
            ? metadataName
            : (email.split('@')[0] ?? '')),
        image: me.data?.image ?? null,
      },
    },
    isPending: false,
  };
}

const failure = (error: { code?: string; message?: string; status?: number } | null) =>
  error ? { code: error.code, message: error.message, status: error.status } : null;

/**
 * Where GoTrue sends people back to, with the page they were headed for and
 * what the link was for, so `/auth/callback` can say the right thing when it
 * is opened in another browser (`lib/auth/callback.ts`).
 */
export function callbackUrl(next: string | null | undefined, flow: CallbackFlow): string {
  return `${window.location.origin}/auth/callback?flow=${flow}&next=${encodeURIComponent(safeNextPath(next))}`;
}

export const signIn = {
  async email(input: { email: string; password: string }): Promise<{ error: AuthFailure | null }> {
    const { error } = await supabase().auth.signInWithPassword(input);
    return { error: failure(error) };
  },

  /** Leaves the page for the provider; it comes back through `/auth/callback`. */
  async oauth(
    provider: 'github' | 'google',
    next?: string | null,
  ): Promise<{ error: AuthFailure | null }> {
    const { error } = await supabase().auth.signInWithOAuth({
      provider,
      options: { redirectTo: callbackUrl(next, 'signin') },
    });
    return { error: failure(error) };
  },

  /**
   * Emails a one-time sign-in link. Existing accounts only: an account made
   * from a link would have no name, and sign-up is where people choose one.
   *
   * An address with no account is answered exactly like one with, so this
   * screen never tells a stranger who has an account here.
   */
  async link(input: { email: string; next?: string | null }): Promise<{
    error: AuthFailure | null;
  }> {
    const { error } = await supabase().auth.signInWithOtp({
      email: input.email,
      options: { shouldCreateUser: false, emailRedirectTo: callbackUrl(input.next, 'magiclink') },
    });
    if (error?.code === 'otp_disabled') return { error: null };
    return { error: failure(error) };
  },
};

/**
 * Emails a link that signs the person in on `/reset-password`. GoTrue answers
 * the same whether or not the address has an account.
 */
export async function requestPasswordReset(email: string): Promise<{ error: AuthFailure | null }> {
  const { error } = await supabase().auth.resetPasswordForEmail(email, {
    redirectTo: callbackUrl('/reset-password', 'recovery'),
  });
  return { error: failure(error) };
}

/**
 * Sets a new password for whoever is signed in. GoTrue keeps this session and
 * ends every other one, so a stolen session elsewhere stops working.
 */
export async function setPassword(password: string): Promise<{ error: AuthFailure | null }> {
  const { error } = await supabase().auth.updateUser({ password });
  return { error: failure(error) };
}

/**
 * Starts an address change. Nothing changes until a link sent to the old
 * address and one sent to the new are both opened (secure email change,
 * `infra/auth/entrypoint.sh`).
 */
export async function changeEmail(
  email: string,
  next: string,
): Promise<{ error: AuthFailure | null }> {
  const { error } = await supabase().auth.updateUser(
    { email },
    { emailRedirectTo: callbackUrl(next, 'email_change') },
  );
  return { error: failure(error) };
}

/**
 * Whether `password` is this account's current one, before Profile changes
 * the password or the address: somebody at an unlocked laptop should not be
 * able to take the account over. Asked of the sign-in server directly, so the
 * session in this browser is left alone, and the throwaway session the check
 * creates is ended at once.
 */
export async function checkPassword(email: string, password: string): Promise<boolean> {
  const headers = { 'content-type': 'application/json', apikey: config.key ?? SELF_HOSTED_KEY };
  const response = await fetch(`${authUrl()}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok) return false;
  const { access_token: token } = (await response.json()) as { access_token?: string };
  if (token) {
    await fetch(`${authUrl()}/auth/v1/logout?scope=local`, {
      method: 'POST',
      headers: { ...headers, authorization: `Bearer ${token}` },
    }).catch(() => undefined);
  }
  return true;
}

export const signUp = {
  /**
   * Creates the account and sends the confirmation email; the link in it comes
   * back through `/auth/callback`. GoTrue answers the same for an address that
   * already has an account, so this never tells a stranger who is registered.
   */
  async email(input: {
    name: string;
    email: string;
    password: string;
    next?: string | null;
  }): Promise<{ error: AuthFailure | null }> {
    const { error } = await supabase().auth.signUp({
      email: input.email,
      password: input.password,
      options: { data: { name: input.name }, emailRedirectTo: callbackUrl(input.next, 'signup') },
    });
    return { error: failure(error) };
  },

  /**
   * Sends the confirmation email again, for an account that signed up but
   * never opened the first link (lost, in spam, or past its hour). Without
   * this, sign-in answers "confirm your address" and offers no way to do it.
   * GoTrue answers the same whether or not the address has an account.
   */
  async resendConfirmation(input: { email: string; next?: string | null }): Promise<{
    error: AuthFailure | null;
  }> {
    const { error } = await supabase().auth.resend({
      type: 'signup',
      email: input.email,
      options: { emailRedirectTo: callbackUrl(input.next, 'signup') },
    });
    return { error: failure(error) };
  },
};

/**
 * Ends this browser's session: GoTrue revokes it, so open sockets close too.
 * Other devices stay signed in.
 */
export async function signOut(): Promise<void> {
  await supabase().auth.signOut({ scope: 'local' });
}

export interface AuthSettings {
  signUpOpen: boolean;
  providers: { github: boolean; google: boolean };
}

/** What the sign-in server offers: whether sign-up is open, and which providers. */
export function useAuthSettings() {
  return useQuery({
    queryKey: ['auth-settings'],
    staleTime: 5 * 60_000,
    retry: 1,
    async queryFn(): Promise<AuthSettings> {
      const response = await fetch(`${authUrl()}/auth/v1/settings`, {
        headers: { apikey: config.key ?? SELF_HOSTED_KEY },
      });
      if (!response.ok) throw new Error(`sign-in settings: ${response.status}`);
      const body = (await response.json()) as {
        disable_signup?: boolean;
        external?: Record<string, boolean>;
      };
      return {
        signUpOpen: body.disable_signup !== true,
        providers: {
          github: body.external?.github === true,
          google: body.external?.google === true,
        },
      };
    },
  });
}

/**
 * Whether this install sends email, so the screens offer sign-in links,
 * password resets and address changes only where they can arrive.
 * Undefined while loading; treat that as "not yet", not as "no".
 */
export function useSignInOptions() {
  return useQuery({
    queryKey: ['sign-in-options'],
    staleTime: 5 * 60_000,
    retry: 1,
    async queryFn(): Promise<{ email: boolean }> {
      const response = await fetch('/api/sign-in/options');
      if (!response.ok) throw new Error(`sign-in options: ${response.status}`);
      return (await response.json()) as { email: boolean };
    },
  });
}
