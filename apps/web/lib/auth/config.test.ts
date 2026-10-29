import { describe, expect, it } from 'vitest';

import { authConfigFromEnv } from './config';

describe('authConfigFromEnv', () => {
  it('is the page origin with no key on a self-hosted install', () => {
    expect(authConfigFromEnv({})).toEqual({ url: null, key: null });
  });

  it('hands over the hosted project URL and publishable key', () => {
    expect(
      authConfigFromEnv({
        SUPABASE_URL: 'https://abcd.supabase.co',
        SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_x',
      }),
    ).toEqual({ url: 'https://abcd.supabase.co', key: 'sb_publishable_x' });
  });

  it('never hands over half: a URL without its key would fail every request', () => {
    expect(authConfigFromEnv({ SUPABASE_URL: 'https://abcd.supabase.co' })).toEqual({
      url: null,
      key: null,
    });
  });
});
