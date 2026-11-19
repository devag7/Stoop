import type { SealedSecret, SecretBinding, SecretSealer } from '@stoop/api';
import { describe, expect, it } from 'vitest';

import { WORKSPACE_ID, createFakeDb, fakeContext, uuid } from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { KEY_SUMMARY_COLUMNS, aiKeyRouter } from './ai-key.js';

/**
 * Bring-your-own provider keys.
 *
 * The property worth most here is negative: a read must not be able to return
 * the credential. That is enforced by every query naming its columns, so the
 * first test asserts on the column list itself rather than on one procedure's
 * output — a new procedure that reached for `select *` would pass a test
 * written against `list`.
 */

const KEY_ID = uuid(70);

/**
 * A row carrying every column a read projects.
 *
 * The fake refuses a fixture missing a selected column, on purpose — a
 * `returning` that hands back whatever it was given turns an assertion about
 * the key into an assertion about this object.
 */
function keyRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: KEY_ID,
    provider: 'anthropic',
    label: 'default',
    hint: 'WXYZ',
    config: null,
    isDefault: false,
    monthlyBudgetUsd: null,
    keyVersion: 1,
    lastUsedAt: null,
    revokedAt: null,
    createdAt: new Date('2026-09-03T00:00:00.000Z'),
    ...overrides,
  };
}

/**
 * A sealer that records rather than encrypts.
 *
 * Deliberately not the real one. What is under test here is whether the
 * procedures seal at all, bind what they should, and keep the result out of
 * their responses — `packages/server-core/src/secrets.test.ts` is where the ciphertext
 * has to actually resist anything.
 */
function recordingSealer() {
  const sealed: Array<{ plaintext: string; binding: SecretBinding }> = [];
  const sealer: SecretSealer = {
    seal(plaintext: string, binding: SecretBinding): SealedSecret {
      sealed.push({ plaintext, binding });
      return {
        ciphertext: Buffer.from(`sealed:${plaintext}`),
        iv: Buffer.from('iv'),
        authTag: Buffer.from('tag'),
        keyVersion: 1,
      };
    },
    open(): string {
      throw new Error('opening is not part of these procedures');
    },
  };
  return { sealer, sealed };
}

function makeCaller(replies: readonly (readonly Record<string, unknown>[])[] = []) {
  const { sealer, sealed } = recordingSealer();
  const fake = createFakeDb({ role: 'admin', replies });
  return {
    ...fake,
    sealed,
    caller: createCallerFactory(aiKeyRouter)(fakeContext(fake.db, { secrets: sealer })),
  };
}

describe('what a read can return', () => {
  it('has no column that could carry the credential', () => {
    // The whole guarantee, asserted where it is made rather than where it is
    // used. `ciphertext` appearing here would leak every key in the workspace
    // to anyone who can list them, and the list procedure would look unchanged.
    const columns = Object.keys(KEY_SUMMARY_COLUMNS);
    expect(columns).not.toContain('ciphertext');
    expect(columns).not.toContain('iv');
    expect(columns).not.toContain('authTag');
    expect(columns).toContain('hint');
    expect(columns).toContain('label');
  });

  it('hides revoked keys unless asked for them', async () => {
    const { caller, ops } = makeCaller([[]]);
    await caller.list({});
    expect(ops[0]?.where).toContain('"ai_keys"."revoked_at" is null');
  });

  it('shows revoked keys when asked, because that is the audit question', async () => {
    const { caller, ops } = makeCaller([[]]);
    await caller.list({ includeRevoked: true });
    expect(ops[0]?.where).not.toContain('revoked_at');
  });
});

describe('storing a key', () => {
  const create = { provider: 'anthropic' as const, key: 'sk-ant-api03-abcdefgh-WXYZ' };

  it('never writes the credential to a column', async () => {
    const { caller, ops } = makeCaller([[keyRow()]]);
    await caller.create(create);

    const written = JSON.stringify(ops[0]?.values[0]);
    expect(written).not.toContain(create.key);
  });

  it('binds the ciphertext to the row it will sit in', async () => {
    // Not decoration: the binding is what stops a ciphertext moved between rows
    // from opening. Sealing against anything less specific than the row makes
    // that check vacuous.
    const { caller, ops, sealed } = makeCaller([[keyRow()]]);
    await caller.create(create);

    expect(sealed).toHaveLength(1);
    expect(sealed[0]?.plaintext).toBe(create.key);
    expect(sealed[0]?.binding.workspaceId).toBe(WORKSPACE_ID);
    expect(sealed[0]?.binding.provider).toBe('anthropic');
    // The id is generated before the insert precisely so it can be bound.
    expect(sealed[0]?.binding.id).toBe(ops[0]?.values[0]?.id);
  });

  it('keeps only the last four characters as a hint', async () => {
    // A prefix would be worse than useless: every Anthropic key starts
    // `sk-ant-`, so it would identify nothing while looking like it did.
    const { caller, ops } = makeCaller([[keyRow()]]);
    await caller.create(create);
    expect(ops[0]?.values[0]?.hint).toBe('WXYZ');
  });

  it('accepts a provider that needs no credential', async () => {
    // Ollama, with a base URL and nothing to authenticate with.
    const { caller, sealed } = makeCaller([[keyRow()]]);
    await caller.create({
      provider: 'ollama',
      key: '',
      config: { baseUrl: 'http://localhost:11434' },
    });
    expect(sealed[0]?.plaintext).toBe('');
  });

  it('refuses to store anything at all when there is no way to encrypt it', async () => {
    // The one behaviour that must never degrade gracefully. A server without
    // ENCRYPTION_MASTER_KEY refuses the key; it does not keep it in the clear.
    const fake = createFakeDb({ role: 'admin', replies: [[keyRow()]] });
    const caller = createCallerFactory(aiKeyRouter)(fakeContext(fake.db));

    await expect(caller.create(create)).rejects.toMatchObject({
      code: 'INTERNAL_SERVER_ERROR',
    });
    expect(fake.ops).toHaveLength(0);
  });

  it('leaves one default per provider when told to', async () => {
    const { caller, ops } = makeCaller([[keyRow()], [], []]);
    await caller.create({ ...create, isDefault: true });

    // Clear, then set — both in the caller's transaction, so there is never a
    // moment with two defaults or none.
    expect(ops[1]?.set?.isDefault).toBe(false);
    expect(ops[2]?.set?.isDefault).toBe(true);
    // The id generated for the insert, not a fixture's — the sealing happens
    // before the row exists, so the procedure chooses the id.
    expect(ops[2]?.params).toContain(ops[0]?.values[0]?.id);
  });
});

/**
 * A spend cap has to be enforceable to be stored.
 *
 * `monthly_budget_usd` sat in the schema for four phases with nothing reading
 * it, and the reason enforcement never landed is that it needs prices. The
 * resolution is that the two travel together: these tests are what stop the
 * column going back to being a number somebody believes.
 */
describe('a budget and the prices that make it enforceable', () => {
  const PRICES = { inputUsdPerMillionTokens: 3, outputUsdPerMillionTokens: 15 };

  it('refuses a budget on a key with no prices', async () => {
    const { caller } = makeCaller([[keyRow()]]);
    await expect(
      caller.create({
        provider: 'anthropic',
        key: 'sk-ant-api03-abcdefgh-WXYZ',
        monthlyBudgetUsd: 20,
      }),
    ).rejects.toMatchObject({ cause: { code: 'VALIDATION_FAILED' } });
  });

  it('names both fields that are missing, because the message is the fix', async () => {
    const { caller } = makeCaller([[keyRow()]]);
    const error = await caller
      .create({ provider: 'anthropic', key: 'sk-x', monthlyBudgetUsd: 20 })
      .catch((thrown: unknown) => thrown as { message: string });

    expect(error.message).toContain('inputUsdPerMillionTokens');
    expect(error.message).toContain('outputUsdPerMillionTokens');
  });

  it('stores a budget when the prices are there', async () => {
    const { caller, ops } = makeCaller([
      [keyRow({ config: PRICES, monthlyBudgetUsd: '20.00' })],
      [],
    ]);
    await caller.create({
      provider: 'anthropic',
      key: 'sk-ant-api03-abcdefgh-WXYZ',
      config: PRICES,
      monthlyBudgetUsd: 20,
    });

    expect(ops[0]?.values[0]?.monthlyBudgetUsd).toBe('20');
  });

  it('refuses an update that would take the prices away from a standing budget', async () => {
    // The dangerous direction, and the one a naive check misses: the budget is
    // not in this input at all, so a guard that only looked at the input would
    // let the cap survive with nothing left to compute it from.
    const { caller } = makeCaller([
      [{ id: KEY_ID, provider: 'anthropic', config: PRICES, monthlyBudgetUsd: '20.00' }],
    ]);
    await expect(caller.update({ id: KEY_ID, config: {} })).rejects.toMatchObject({
      cause: { code: 'VALIDATION_FAILED' },
    });
  });

  it('allows clearing the prices once the budget is cleared in the same call', async () => {
    const { caller } = makeCaller([
      [{ id: KEY_ID, provider: 'anthropic', config: PRICES, monthlyBudgetUsd: '20.00' }],
      [keyRow()],
    ]);
    await expect(
      caller.update({ id: KEY_ID, config: {}, monthlyBudgetUsd: null }),
    ).resolves.toBeDefined();
  });
});

describe('replacing and revoking', () => {
  it('moves the hint when the credential is replaced', async () => {
    // Otherwise the UI goes on naming a key that is no longer there, which is
    // the exact moment somebody decides the rotation did not work.
    const { caller, ops } = makeCaller([
      [{ id: KEY_ID, provider: 'anthropic', config: null, monthlyBudgetUsd: null }],
      [keyRow()],
    ]);
    await caller.update({ id: KEY_ID, key: 'sk-ant-api03-zzzzzzzz-6789' });

    expect(ops[1]?.set?.hint).toBe('6789');
    expect(JSON.stringify(ops[1]?.set)).not.toContain('zzzzzzzz');
  });

  it('leaves the stored credential alone when the update does not mention it', async () => {
    const { caller, ops, sealed } = makeCaller([
      [{ id: KEY_ID, provider: 'anthropic', config: null, monthlyBudgetUsd: null }],
      [keyRow()],
    ]);
    await caller.update({ id: KEY_ID, label: 'renamed' });

    expect(sealed).toHaveLength(0);
    expect(ops[1]?.set).not.toHaveProperty('ciphertext');
  });

  it('revokes rather than deletes', async () => {
    // The row is the trail an operator follows after a credential leaks: who
    // added it, and when it was last used. Deleting destroys that answer at the
    // moment somebody asks for it.
    const { caller, ops } = makeCaller([[keyRow()]]);
    await caller.revoke({ id: KEY_ID });

    expect(ops[0]?.kind).toBe('update');
    expect(ops[0]?.set?.revokedAt).toBeInstanceOf(Date);
    // And it stops being the default, or the next call would still reach for it.
    expect(ops[0]?.set?.isDefault).toBe(false);
  });

  it('will not revoke the same key twice', async () => {
    const { caller, ops } = makeCaller([[keyRow()]]);
    await caller.revoke({ id: KEY_ID });
    expect(ops[0]?.where).toContain('"ai_keys"."revoked_at" is null');
  });
});
