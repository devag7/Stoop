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

/** Where GoTrue sends people back to, with the page they were headed for. */
export function callbackUrl(next: string | null | undefined): string {
  return `${window.location.origin}/auth/callback?next=${encodeURIComponent(safeNextPath(next))}`;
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
      options: { redirectTo: callbackUrl(next) },
    });
    return { error: failure(error) };
  },
};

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
      options: { data: { name: input.name }, emailRedirectTo: callbackUrl(input.next) },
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
