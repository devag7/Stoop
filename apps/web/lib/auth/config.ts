/**
 * How the browser reaches the sign-in server, decided per request on the
 * server and handed to `AuthProvider`. Never a build-time `NEXT_PUBLIC_`
 * value: one Docker image serves every self-hosted install.
 *
 *   self-hosted: both null; the browser uses its own origin (`/auth/v1` is
 *   proxied by the API process) and needs no key.
 *   hosted: the Supabase project URL and its publishable key, both public.
 */
export interface AuthConfig {
  url: string | null;
  key: string | null;
}

export function authConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): AuthConfig {
  const url = env.SUPABASE_URL?.trim() || null;
  const key = env.SUPABASE_PUBLISHABLE_KEY?.trim() || null;
  return url && key ? { url, key } : { url: null, key: null };
}
