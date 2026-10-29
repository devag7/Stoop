import { describe, expect, it } from 'vitest';

import { modeFor, sectionOf } from './navigation';

const BASE = '/w/acme';

describe('which rail item lights up', () => {
  it('matches whole segments, so /inbox is never mistaken for a shorter prefix', () => {
    // The bug this exists for: a `startsWith(`${base}/i`)` check matched
    // `/inbox` too, so the Inbox item could never be current, on any path.
    expect(modeFor(`${BASE}/inbox`, BASE)).toBe('activity');
    expect(modeFor(`${BASE}/inbox?view=unread`, BASE)).toBe('activity');
  });

  it('keeps channels under home and DMs where they belong', () => {
    expect(modeFor(`${BASE}/c`, BASE)).toBe('home');
    expect(modeFor(`${BASE}/c/abc`, BASE)).toBe('home');
    expect(modeFor(`${BASE}/dms`, BASE)).toBe('dms');
  });

  it('sends settings to agents, except your profile and the workspace ones', () => {
    expect(modeFor(`${BASE}/settings/ai`, BASE)).toBe('agents');
    expect(modeFor(`${BASE}/assistant`, BASE)).toBe('agents');
    expect(modeFor(`${BASE}/settings/teams`, BASE)).toBe('home');
    // Your own profile is not an agent setting (it lit up Agents until Oct 29).
    expect(modeFor(`${BASE}/settings/profile`, BASE)).toBe('home');
    expect(modeFor(`${BASE}/settings/people`, BASE)).toBe('home');
    expect(modeFor(`${BASE}/settings/workspace`, BASE)).toBe('home');
    expect(modeFor(`${BASE}/settings/new-workspace`, BASE)).toBe('home');
  });

  it('falls back to home for the overview and anything unknown', () => {
    expect(modeFor(BASE, BASE)).toBe('home');
    expect(modeFor(`${BASE}/d`, BASE)).toBe('home');
    expect(modeFor(`${BASE}/saved`, BASE)).toBe('home');
    expect(modeFor('/somewhere/else', BASE)).toBe('home');
  });
});

describe('sectionOf', () => {
  it('takes the first segment and nothing more', () => {
    expect(sectionOf(`${BASE}/c/abc/def`, BASE)).toBe('c');
    expect(sectionOf(`${BASE}/inbox?view=all`, BASE)).toBe('inbox');
    expect(sectionOf(`${BASE}/saved#top`, BASE)).toBe('saved');
  });

  it('returns nothing for the base itself or an unrelated path', () => {
    expect(sectionOf(BASE, BASE)).toBe('');
    expect(sectionOf('/w/other/c/abc', BASE)).toBe('');
  });
});
