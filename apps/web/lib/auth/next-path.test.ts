import { describe, expect, it } from 'vitest';

import { safeNextPath } from './next-path';

describe('safeNextPath', () => {
  it('keeps a path on this site, query and all', () => {
    expect(safeNextPath('/w/acme/c/123?thread=9')).toBe('/w/acme/c/123?thread=9');
    expect(safeNextPath('/invite/a/b')).toBe('/invite/a/b');
  });

  it('falls back for anything that could leave the site', () => {
    for (const raw of [
      'https://evil.example',
      '//evil.example',
      '/\\evil.example',
      'javascript:alert(1)',
      'http://127.0.0.1:9/stolen',
      '/\t/evil.example',
      '/\n/evil.example',
      'w/relative',
      '',
      null,
      undefined,
    ]) {
      expect(safeNextPath(raw), String(raw)).toBe('/w');
    }
  });

  it('uses the fallback it is given', () => {
    expect(safeNextPath('//x', '/sign-in')).toBe('/sign-in');
  });
});
