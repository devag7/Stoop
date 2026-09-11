import { describe, expect, it } from 'vitest';

import { modeFor, sectionOf } from './navigation';

const BASE = '/w/acme';

describe('which rail item lights up', () => {
  it('does not let /inbox be swallowed by the work section', () => {
    // The bug this exists for: `startsWith(`${base}/i`)` matched `/inbox` too,
    // and the work branch was tested first — so the Inbox item could never be
    // current, on any path, ever.
    expect(modeFor(`${BASE}/inbox`, BASE)).toBe('activity');
    expect(modeFor(`${BASE}/inbox?view=unread`, BASE)).toBe('activity');
  });

  it('still puts a work item under work', () => {
    expect(modeFor(`${BASE}/i/11111111-1111-4111-8111-111111111111`, BASE)).toBe('work');
  });

  it('does not let /intake be swallowed either', () => {
    expect(modeFor(`${BASE}/intake`, BASE)).toBe('work');
    expect(modeFor(`${BASE}/i/abc`, BASE)).toBe('work');
  });

  it('keeps channels under home, DMs and projects where they belong', () => {
    expect(modeFor(`${BASE}/c`, BASE)).toBe('home');
    expect(modeFor(`${BASE}/c/abc`, BASE)).toBe('home');
    expect(modeFor(`${BASE}/dms`, BASE)).toBe('dms');
    expect(modeFor(`${BASE}/p/abc`, BASE)).toBe('work');
    expect(modeFor(`${BASE}/goals`, BASE)).toBe('work');
  });

  it('sends settings to agents, except teams', () => {
    expect(modeFor(`${BASE}/settings/ai`, BASE)).toBe('agents');
    expect(modeFor(`${BASE}/assistant`, BASE)).toBe('agents');
    expect(modeFor(`${BASE}/settings/teams`, BASE)).toBe('home');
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
    expect(sectionOf(`${BASE}/p/abc/def`, BASE)).toBe('p');
    expect(sectionOf(`${BASE}/inbox?view=all`, BASE)).toBe('inbox');
    expect(sectionOf(`${BASE}/goals#top`, BASE)).toBe('goals');
  });

  it('returns nothing for the base itself or an unrelated path', () => {
    expect(sectionOf(BASE, BASE)).toBe('');
    expect(sectionOf('/w/other/p/abc', BASE)).toBe('');
  });
});
