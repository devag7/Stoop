import { describe, expect, it } from 'vitest';

import type { Env } from './env.js';
import { createSecretSealer } from './secrets.js';

/**
 * Provider keys at rest.
 *
 * These are the tests for the one file in the repository whose failure is
 * silent and total: a bug here does not throw, it stores something openable by
 * the wrong party, or openable as somebody else's. So every case is about a
 * ciphertext being refused where it should be, rather than about the happy
 * path, which is one test.
 */

const env = { ENCRYPTION_MASTER_KEY: 'a'.repeat(48) } as Env;
const other = { ENCRYPTION_MASTER_KEY: 'b'.repeat(48) } as Env;

const sealer = createSecretSealer(env);

const BINDING = {
  id: '00000000-0000-4000-8000-000000000001',
  workspaceId: '00000000-0000-4000-8000-0000000000a1',
  provider: 'anthropic',
};

const KEY = 'sk-ant-api03-not-a-real-credential';

describe('sealing and opening', () => {
  it('returns exactly what went in', () => {
    expect(sealer.open(sealer.seal(KEY, BINDING), BINDING)).toBe(KEY);
  });

  it('handles a provider that needs no credential at all', () => {
    // Ollama. An empty string rather than a nullable column nothing else uses.
    expect(sealer.open(sealer.seal('', BINDING), BINDING)).toBe('');
  });

  it('never produces the same ciphertext twice for the same key', () => {
    // A fresh IV per seal. Without it, two workspaces using the same provider
    // key would be visibly using the same provider key, to anyone with the
    // table — and GCM under a repeated IV and key leaks far more than that.
    const a = sealer.seal(KEY, BINDING);
    const b = sealer.seal(KEY, BINDING);
    expect(a.iv.equals(b.iv)).toBe(false);
    expect(a.ciphertext.equals(b.ciphertext)).toBe(false);
  });

  it('stamps the master key version it used', () => {
    expect(sealer.seal(KEY, BINDING).keyVersion).toBe(1);
  });
});

describe('what a ciphertext refuses', () => {
  it('will not open under another row id', () => {
    // The case a database backup makes plausible: one row's bytes ending up in
    // another row. "It decrypted" would be the only signal that happened.
    const sealed = sealer.seal(KEY, BINDING);
    expect(() =>
      sealer.open(sealed, { ...BINDING, id: '00000000-0000-4000-8000-000000000002' }),
    ).toThrow();
  });

  it('will not open under another workspace', () => {
    const sealed = sealer.seal(KEY, BINDING);
    expect(() =>
      sealer.open(sealed, { ...BINDING, workspaceId: '00000000-0000-4000-8000-0000000000a2' }),
    ).toThrow();
  });

  it('will not open under another provider', () => {
    // Otherwise a row retyped from `anthropic` to `openai` would send an
    // Anthropic credential to OpenAI.
    const sealed = sealer.seal(KEY, BINDING);
    expect(() => sealer.open(sealed, { ...BINDING, provider: 'openai' })).toThrow();
  });

  it('will not open under a different master key', () => {
    const sealed = sealer.seal(KEY, BINDING);
    expect(() => createSecretSealer(other).open(sealed, BINDING)).toThrow();
  });

  it('will not open when a byte of the ciphertext changed', () => {
    // What the auth tag is for. Without it GCM is malleable: an attacker with
    // write access to the column could flip bits in the plaintext without
    // knowing it.
    const sealed = sealer.seal(KEY, BINDING);
    const tampered = Buffer.from(sealed.ciphertext);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    expect(() => sealer.open({ ...sealed, ciphertext: tampered }, BINDING)).toThrow();
  });

  it('will not open when the auth tag is replaced', () => {
    const sealed = sealer.seal(KEY, BINDING);
    const forged = Buffer.alloc(sealed.authTag.length);
    expect(() => sealer.open({ ...sealed, authTag: forged }, BINDING)).toThrow();
  });

  it('says so plainly when it does not have the master key that sealed it', () => {
    // Mid-rotation this is the difference between "your data is corrupt" and
    // "this server is missing a key". Both fail; only one is actionable.
    const sealed = sealer.seal(KEY, BINDING);
    expect(() => sealer.open({ ...sealed, keyVersion: 2 }, BINDING)).toThrow(
      /master key version 2.*only has version 1/,
    );
  });
});

describe('the binding cannot be ambiguous', () => {
  it('distinguishes fields that would collide if simply concatenated', () => {
    // `('a','bc')` and `('ab','c')` must not derive the same key. A collision
    // here means two rows sharing an encryption key, which is the thing the
    // per-row derivation exists to prevent.
    const left = sealer.seal(KEY, { ...BINDING, workspaceId: 'a', provider: 'bc' });
    expect(() => sealer.open(left, { ...BINDING, workspaceId: 'ab', provider: 'c' })).toThrow();
  });
});
