import { describe, expect, it } from 'vitest';

import { REDACTED_PATHS } from './server.js';

/**
 * The log redaction list, pinned to the field names secrets actually live in.
 *
 * A redaction list is the kind of control that looks finished the moment it
 * exists and stops covering anything the moment a field is renamed — the same
 * shape as the confirm-before-write check that had an error code, a status, a
 * header and two passing tests while the check itself asked whether a string
 * was empty (CONTEXT.md §10).
 *
 * So these assert the *pairing*: for each place a secret is held, the name it
 * is held under is in the list. If somebody renames `ResolvedProviderKey`'s
 * container, or trims an entry that looks unused because nothing logs it
 * today, this fails instead of the next diagnostic printing an API key.
 */
describe('what must never reach the log', () => {
  const paths = new Set<string>(REDACTED_PATHS);

  it('covers the inbound credentials a request carries', () => {
    // The bearer token and the session cookie are the two ways a request
    // authenticates, and Fastify logs request headers on error.
    expect(paths).toContain('req.headers.authorization');
    expect(paths).toContain('req.headers.cookie');
    expect(paths).toContain('res.headers["set-cookie"]');
  });

  it('covers the container the plaintext provider key travels in', () => {
    // `openProviderKey` returns `{ id, provider, key, config, … }` — the
    // plaintext credential under `key`. Logged as part of anything, the
    // container is what gets censored.
    expect(paths).toContain('*.credential');
  });

  it('does not censor a project key, which is the most useful thing in a log line', () => {
    // The reason the entry above is `*.credential` and not `*.key`. `PLT-318`
    // in a log line is how somebody finds the request they are looking for.
    expect(paths).not.toContain('*.key');
  });

  it('covers the sealed columns, so a row dump is not a key dump', () => {
    expect(paths).toContain('*.ciphertext');
  });

  it('covers the words secrets are usually called', () => {
    expect(paths).toContain('*.password');
    expect(paths).toContain('*.token');
    expect(paths).toContain('*.apiKey');
    expect(paths).toContain('*.secret');
  });

  it('has no duplicate entries, because a duplicate hides a typo', () => {
    // Two entries meant to be different, one of them mistyped, reads as
    // coverage and is one path.
    expect(paths.size).toBe(REDACTED_PATHS.length);
  });
});
