import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

import type { SealedSecret, SecretBinding, SecretSealer } from '@sprintwire/api';
import type { Env } from './env.js';

/**
 * Provider keys at rest.
 *
 * The master key lives here and only here — `packages/api` decides which
 * secrets exist and who may touch them, and never holds the thing that unlocks
 * them. Same division as `StorageSigner`, for a stronger reason.
 *
 * ## What is actually done
 *
 * Each row gets its own encryption key, derived with HKDF-SHA256 from the
 * master key and that row's identity. The row's bytes are then AES-256-GCM
 * sealed under it, with the same identity as additional authenticated data.
 *
 * Deriving rather than storing a wrapped data key is a deliberate simplifica-
 * tion of the classic envelope scheme, and the schema comment on `ai_keys` says
 * so. It keeps the property that matters — one row's key is useless against
 * another, and rotating the master key never means asking users for their
 * provider keys again — at the cost that rotation re-encrypts rows instead of
 * re-wrapping them. For a handful of keys per workspace that is not a cost.
 *
 * The identity goes into both the derivation and the additional data. That is
 * redundant on purpose: the derivation is what makes the key row-specific, and
 * the AAD is what still refuses a cross-row paste if the derivation is ever
 * changed.
 */

/** The only master key version this build knows how to open. */
const CURRENT_KEY_VERSION = 1;

/** Fixed, and not secret. HKDF's salt has to be stable, not unpredictable. */
const HKDF_SALT = Buffer.from('sprintwire:ai-key-derivation:v1');

/** AES-256-GCM. 12 bytes is the size the mode is defined for. */
const IV_BYTES = 12;
const KEY_BYTES = 32;

/**
 * The string a row is bound to.
 *
 * Ordered and delimited so two different bindings cannot produce the same
 * string — `('a', 'bc')` and `('ab', 'c')` would collide on concatenation
 * alone, and a collision here means two rows sharing a key.
 */
function identity(binding: SecretBinding, keyVersion: number): string {
  return `v${keyVersion}|${binding.workspaceId}|${binding.provider}|${binding.id}`;
}

function deriveKey(master: string, info: string): Buffer {
  return Buffer.from(hkdfSync('sha256', Buffer.from(master, 'utf8'), HKDF_SALT, info, KEY_BYTES));
}

export function createSecretSealer(env: Env): SecretSealer {
  const master = env.ENCRYPTION_MASTER_KEY;

  return {
    seal(plaintext: string, binding: SecretBinding): SealedSecret {
      const info = identity(binding, CURRENT_KEY_VERSION);
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv('aes-256-gcm', deriveKey(master, info), iv);
      cipher.setAAD(Buffer.from(info, 'utf8'));

      const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      return { ciphertext, iv, authTag: cipher.getAuthTag(), keyVersion: CURRENT_KEY_VERSION };
    },

    open(sealed: SealedSecret, binding: SecretBinding): string {
      // Refused rather than attempted. Opening a row sealed by a master key
      // this build does not have would fail the GCM tag anyway, but the error
      // would read as corruption; an operator mid-rotation needs to be told
      // which it is.
      if (sealed.keyVersion !== CURRENT_KEY_VERSION) {
        throw new Error(
          `This provider key was sealed with master key version ${sealed.keyVersion}, and this server only has version ${CURRENT_KEY_VERSION}.`,
        );
      }

      const info = identity(binding, sealed.keyVersion);
      const decipher = createDecipheriv('aes-256-gcm', deriveKey(master, info), sealed.iv);
      decipher.setAAD(Buffer.from(info, 'utf8'));
      decipher.setAuthTag(sealed.authTag);

      // Throws `Unsupported state or unable to authenticate data` when the tag
      // does not verify — which is the case that matters: tampered ciphertext,
      // or a row's bytes moved to a different row.
      return Buffer.concat([decipher.update(sealed.ciphertext), decipher.final()]).toString('utf8');
    },
  };
}
