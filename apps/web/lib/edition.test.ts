import { describe, expect, it } from 'vitest';

import { edition, siteUrl } from './edition';

describe('edition', () => {
  it('is self-host unless told otherwise, so an existing install is unchanged', () => {
    expect(edition({})).toBe('self-host');
    expect(edition({ STOOP_EDITION: 'self-host' })).toBe('self-host');
    expect(edition({ STOOP_EDITION: 'something-else' })).toBe('self-host');
  });

  it('is cloud only when set exactly', () => {
    expect(edition({ STOOP_EDITION: 'cloud' })).toBe('cloud');
    expect(edition({ STOOP_EDITION: 'Cloud' })).toBe('self-host');
  });
});

describe('siteUrl', () => {
  it('uses APP_URL without a trailing slash', () => {
    expect(siteUrl({ APP_URL: 'https://stoop.devshipit.com/' })).toBe(
      'https://stoop.devshipit.com',
    );
  });

  it('falls back to the hosted address', () => {
    expect(siteUrl({})).toBe('https://stoop.devshipit.com');
  });
});
