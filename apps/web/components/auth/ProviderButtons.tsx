'use client';

import { Button } from '@/components/ui/Button';
import { authErrorMessage, signIn, useAuthSettings } from '@/lib/auth-client';
import { GithubLogo, GoogleLogo } from '@phosphor-icons/react';
import { useState } from 'react';

/**
 * "Continue with GitHub / Google", for the providers this install has turned
 * on (GITHUB_CLIENT_ID and friends; the sign-in server reports which). Nothing
 * at all when there are none, which is the default.
 */
export function ProviderButtons({
  next,
  onError,
}: {
  next: string | null;
  onError: (message: string) => void;
}) {
  const settings = useAuthSettings();
  const [leaving, setLeaving] = useState<'github' | 'google' | null>(null);

  const providers = settings.data?.providers;
  if (!providers || (!providers.github && !providers.google)) return null;

  async function go(provider: 'github' | 'google') {
    setLeaving(provider);
    const { error } = await signIn.oauth(provider, next);
    // On success the browser is already on its way to the provider.
    if (error) {
      setLeaving(null);
      onError(authErrorMessage(error));
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {providers.github ? (
        <Button
          type="button"
          variant="secondary"
          className="w-full"
          loading={leaving === 'github'}
          disabled={leaving !== null}
          onClick={() => go('github')}
        >
          <GithubLogo aria-hidden="true" size={18} weight="fill" />
          Continue with GitHub
        </Button>
      ) : null}
      {providers.google ? (
        <Button
          type="button"
          variant="secondary"
          className="w-full"
          loading={leaving === 'google'}
          disabled={leaving !== null}
          onClick={() => go('google')}
        >
          <GoogleLogo aria-hidden="true" size={18} weight="bold" />
          Continue with Google
        </Button>
      ) : null}
      <div className="flex items-center gap-3 text-tertiary text-xs" aria-hidden="true">
        <span className="h-px flex-1 bg-border-subtle" />
        or with email
        <span className="h-px flex-1 bg-border-subtle" />
      </div>
    </div>
  );
}
