import { describe, expect, it } from 'vitest';

import {
  CONSENT_KEY,
  isMeasuredPath,
  measurementId,
  readConsent,
  stripUrl,
  writeConsent,
} from './analytics';

describe('isMeasuredPath', () => {
  it('counts the public pages and nothing in or around the app', () => {
    for (const path of ['/', '/pricing', '/slack-alternative', '/legal/privacy']) {
      expect(isMeasuredPath(path), path).toBe(true);
    }
    for (const path of ['/w', '/w/acme/c/123', '/sign-in', '/sign-up', '/invite/a/b', '/api/x']) {
      expect(isMeasuredPath(path), path).toBe(false);
    }
  });
});

describe('stripUrl', () => {
  it('drops the query string and the fragment, which can carry tokens or emails', () => {
    expect(stripUrl('https://stoop.devshipit.com/pricing?email=a@b.c&token=x#faq')).toBe(
      'https://stoop.devshipit.com/pricing',
    );
  });

  it('drops what it cannot parse', () => {
    expect(stripUrl('not a url')).toBeNull();
  });
});

describe('measurementId', () => {
  it('accepts a GA4 ID and nothing else', () => {
    expect(measurementId(' G-Z9GFNXS16C ')).toBe('G-Z9GFNXS16C');
    expect(measurementId(undefined)).toBeNull();
    expect(measurementId('')).toBeNull();
    expect(measurementId('UA-12345-1')).toBeNull();
    expect(measurementId('G-<script>')).toBeNull();
  });
});

describe('consent storage', () => {
  function memory(): Storage {
    const map = new Map<string, string>();
    return {
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => void map.set(key, value),
      removeItem: (key) => void map.delete(key),
      clear: () => map.clear(),
      key: () => null,
      length: 0,
    };
  }

  it('remembers an answer and ignores anything it did not write', () => {
    const storage = memory();
    expect(readConsent(storage)).toBeNull();
    writeConsent(storage, 'granted');
    expect(readConsent(storage)).toBe('granted');
    storage.setItem(CONSENT_KEY, 'yes please');
    expect(readConsent(storage)).toBeNull();
  });

  it('treats blocked storage as no answer, and never throws', () => {
    const blocked = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('SecurityError');
      },
    };
    expect(readConsent(blocked)).toBeNull();
    expect(() => writeConsent(blocked, 'denied')).not.toThrow();
    expect(readConsent(undefined)).toBeNull();
  });
});
