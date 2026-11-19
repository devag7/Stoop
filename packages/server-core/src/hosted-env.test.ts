import { describe, expect, it } from 'vitest';

import { EnvError } from './env.js';
import { loadHostedEnv } from './hosted-env.js';

/** A complete hosted configuration. Each test removes or adds one thing. */
const complete = (): Record<string, string | undefined> => ({
  STOOP_HOSTED: 'true',
  DATABASE_URL: 'postgres://stoop_api:pw@pooler.example.com:6543/postgres?sslmode=require',
  DATABASE_POOL_MODE: 'transaction',
  APP_URL: 'https://stoop.example.com',
  SUPABASE_URL: 'https://ref.supabase.co',
  SUPABASE_SECRET_KEY: 'sb_secret_example',
  ENCRYPTION_MASTER_KEY: 'a'.repeat(64),
  S3_ENDPOINT: 'https://account.r2.cloudflarestorage.com',
  S3_ACCESS_KEY_ID: 'key',
  S3_SECRET_ACCESS_KEY: 'secret',
  EDGE_URL: 'https://rt.example.com',
  EDGE_INTERNAL_KEY: 'k'.repeat(40),
  EDGE_TICKET_PRIVATE_KEY: 'MC4CAQAwBQYDK2VwBCIEI',
});

function problems(source: Record<string, string | undefined>): string {
  try {
    loadHostedEnv(source);
  } catch (error) {
    if (error instanceof EnvError) return error.issues;
    throw error;
  }
  return '';
}

describe('the hosted settings', () => {
  it('accepts a complete hosted configuration', () => {
    const env = loadHostedEnv(complete());
    expect(env.EDGE_URL).toBe('https://rt.example.com');
    expect(env.DATABASE_POOL_MODE).toBe('transaction');
  });

  it('keeps few connections per instance unless told otherwise', () => {
    expect(loadHostedEnv(complete()).DATABASE_POOL_MAX).toBe(3);
    expect(loadHostedEnv({ ...complete(), DATABASE_POOL_MAX: '8' }).DATABASE_POOL_MAX).toBe(8);
  });

  it.each([
    'STOOP_HOSTED',
    'EDGE_URL',
    'EDGE_INTERNAL_KEY',
    'EDGE_TICKET_PRIVATE_KEY',
    'SUPABASE_URL',
    'SUPABASE_SECRET_KEY',
    'S3_ENDPOINT',
  ])('names %s when it is missing', (name) => {
    expect(problems({ ...complete(), [name]: undefined })).toContain(
      name === 'SUPABASE_SECRET_KEY' ? 'SUPABASE_URL' : name,
    );
  });

  it('treats an empty value as missing', () => {
    expect(problems({ ...complete(), EDGE_INTERNAL_KEY: '' })).toContain('EDGE_INTERNAL_KEY');
  });

  it('refuses a short edge key', () => {
    expect(problems({ ...complete(), EDGE_INTERNAL_KEY: 'short' })).toContain(
      'at least 32 characters',
    );
  });

  it('refuses the self-hosted sign-in settings', () => {
    expect(
      problems({
        ...complete(),
        AUTH_JWT_SECRET: 's'.repeat(40),
        AUTH_INTERNAL_URL: 'http://auth:9999',
      }),
    ).toContain('AUTH_JWT_SECRET');
  });

  it('warns, without refusing, when the pool mode does not suit a pooler', () => {
    const warnings: string[] = [];
    loadHostedEnv({ ...complete(), DATABASE_POOL_MODE: undefined }, (m) => warnings.push(m));
    expect(warnings.join()).toContain('DATABASE_POOL_MODE');
  });
});
