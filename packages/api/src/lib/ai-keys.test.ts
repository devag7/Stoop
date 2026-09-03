import type { SealedSecret, SecretBinding, SecretSealer, WorkspaceContext } from '@sprintwire/api';
import { describe, expect, it } from 'vitest';

import { USER_ID, WORKSPACE_ID, createFakeDb, uuid } from '../testing/fake-db.js';
import { markKeyUsed, openProviderKey } from './ai-keys.js';

/**
 * Reading a provider key back.
 *
 * The half of the round trip that matters operationally: revoking a leaked
 * credential has to stop the next call, not the next restart, and a workspace
 * with no key must produce something the user can act on rather than a provider
 * error they cannot.
 */

const KEY_ID = uuid(80);

/** Returns the credential its binding asks for, and records what it was asked. */
function fakeSealer() {
  const opened: SecretBinding[] = [];
  const sealer: SecretSealer = {
    seal(): SealedSecret {
      throw new Error('sealing is not part of this function');
    },
    open(sealed: SealedSecret, binding: SecretBinding): string {
      opened.push(binding);
      return sealed.ciphertext.toString('utf8');
    },
  };
  return { sealer, opened };
}

function keyRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: KEY_ID,
    provider: 'anthropic',
    ciphertext: Buffer.from('sk-ant-the-real-one'),
    iv: Buffer.from('iv'),
    authTag: Buffer.from('tag'),
    keyVersion: 1,
    config: null,
    monthlyBudgetUsd: null,
    ...overrides,
  };
}

function makeContext(replies: readonly (readonly Record<string, unknown>[])[]) {
  const fake = createFakeDb({ role: 'admin', replies });
  const { sealer, opened } = fakeSealer();
  const ctx = {
    db: fake.db,
    session: { userId: USER_ID, email: 'dev@example.com' },
    actor: { kind: 'human', userId: USER_ID },
    request: {},
    secrets: sealer,
    workspace: { id: WORKSPACE_ID, slug: 'acme' },
    role: 'admin',
    emit: () => undefined,
  } as unknown as WorkspaceContext;

  return { ctx, ops: fake.ops, opened };
}

describe('opening the key for a provider', () => {
  it('returns the credential, opened against the row it came from', async () => {
    const { ctx, opened } = makeContext([[keyRow()]]);

    const resolved = await openProviderKey(ctx, 'anthropic');

    expect(resolved.key).toBe('sk-ant-the-real-one');
    // Opening against anything less specific than the row would make the
    // cross-row binding in the sealer vacuous.
    expect(opened[0]).toEqual({
      id: KEY_ID,
      workspaceId: WORKSPACE_ID,
      provider: 'anthropic',
    });
  });

  it('never considers a revoked key', async () => {
    // Revoking is how an operator stops a leaked credential. It has to take
    // effect on the next call, not at the next restart.
    const { ctx, ops } = makeContext([[keyRow()]]);
    await openProviderKey(ctx, 'anthropic');
    expect(ops[0]?.where).toContain('"ai_keys"."revoked_at" is null');
  });

  it('prefers the default, then the newest', async () => {
    // Two keys for one provider is the ordinary state during a rotation, and
    // the one being rotated *to* is the one marked default.
    const { ctx, ops } = makeContext([[keyRow()]]);
    await openProviderKey(ctx, 'anthropic');
    expect(ops[0]?.orderBy?.[0]).toContain('is_default');
    expect(ops[0]?.orderBy?.[1]).toContain('created_at');
    expect(ops[0]?.limit).toBe(1);
  });

  it('asks only within the caller’s workspace', async () => {
    const { ctx, ops } = makeContext([[keyRow()]]);
    await openProviderKey(ctx, 'anthropic');
    expect(ops[0]?.params).toContain(WORKSPACE_ID);
  });

  it('writes nothing, so no lock is held across the model round trip', async () => {
    // `markKeyUsed` is a separate call made *after* the provider responds. Doing
    // it here would take a row lock on `ai_keys` and hold it for the whole model
    // latency, so two turns sharing one key would run one after the other.
    const { ctx, ops } = makeContext([[keyRow()]]);
    await openProviderKey(ctx, 'anthropic');

    expect(ops.every((op) => op.kind === 'select')).toBe(true);
  });

  it('records the key as used when told to, separately', async () => {
    const { ctx, ops } = makeContext([[]]);
    await markKeyUsed(ctx, KEY_ID);

    expect(ops[0]?.kind).toBe('update');
    expect(ops[0]?.set?.lastUsedAt).toBeInstanceOf(Date);
    expect(ops[0]?.params).toContain(KEY_ID);
  });

  it('tells the user to add a key rather than reporting a provider failure', async () => {
    // AI_KEY_MISSING is the one the assistant renders as "add a key in Settings
    // → AI". A provider error here would be true and useless.
    const { ctx } = makeContext([[]]);
    await expect(openProviderKey(ctx, 'anthropic')).rejects.toMatchObject({
      code: 'AI_KEY_MISSING',
    });
  });

  it('refuses when the server cannot decrypt anything', async () => {
    const fake = createFakeDb({ role: 'admin', replies: [[keyRow()]] });
    const ctx = {
      db: fake.db,
      session: { userId: USER_ID, email: 'dev@example.com' },
      actor: { kind: 'human', userId: USER_ID },
      request: {},
      workspace: { id: WORKSPACE_ID, slug: 'acme' },
      role: 'admin',
      emit: () => undefined,
    } as unknown as WorkspaceContext;

    await expect(openProviderKey(ctx, 'anthropic')).rejects.toMatchObject({ code: 'INTERNAL' });
    // And asked the database for nothing, rather than reading a row it could
    // not have used.
    expect(fake.ops).toHaveLength(0);
  });

  it('carries the provider’s own settings through', async () => {
    // Ollama's base URL, Azure's deployment name. The adapter needs them and
    // they are not secrets.
    const { ctx } = makeContext([
      [keyRow({ provider: 'ollama', config: { baseUrl: 'http://localhost:11434' } })],
    ]);
    const resolved = await openProviderKey(ctx, 'ollama');
    expect(resolved.config).toEqual({ baseUrl: 'http://localhost:11434' });
  });
});
