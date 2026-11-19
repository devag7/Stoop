import { describe, expect, it } from 'vitest';

import { fingerprintArgs } from '../lib/approvals.js';
import { USER_ID, WORKSPACE_ID, createFakeDb, fakeContext, uuid } from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { aiRouter } from './ai.js';

/**
 * Confirm-before-write, as procedures.
 *
 * The whole mechanism rests on one line: `approve` is refused to an agent. If
 * that check goes, an agent proposes a change and approves its own proposal,
 * and every test above it still passes — the approval exists, it is bound to
 * the right call, it is spent exactly once. It is simply not a person's
 * decision any more. So that is the first thing tested here, and the reason
 * these procedures carry no `ai` block at all.
 */

const APPROVAL_ID = uuid(60);
const OTHER_USER = uuid(61);

function makeCaller(options: Parameters<typeof createFakeDb>[0] = {}, agent = false) {
  const fake = createFakeDb(options);
  const ctx = fakeContext(fake.db, agent ? { actor: { kind: 'agent', origin: 'assistant' } } : {});
  return { ...fake, caller: createCallerFactory(aiRouter)(ctx) };
}

describe('approving', () => {
  it('refuses an agent, whatever it is acting for', async () => {
    const { caller } = makeCaller({ role: 'owner' }, true);
    await expect(caller.approve({ approvalId: APPROVAL_ID })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('refuses an agent asked to decline, for the same reason', async () => {
    // Rejecting is the other half of the decision. An agent that could reject
    // could clear a proposal a person was about to look at.
    const { caller } = makeCaller({ role: 'owner' }, true);
    await expect(caller.reject({ approvalId: APPROVAL_ID })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('names the caller in the predicate, not just the workspace', async () => {
    // A colleague is inside the same row-level security scope. Only the person
    // the agent acts for may approve — anyone else approving would launder a
    // permission the first one does not have.
    const { caller, ops } = makeCaller({
      replies: [[{ id: APPROVAL_ID, path: 'message.delete' }]],
    });
    await caller.approve({ approvalId: APPROVAL_ID });

    expect(ops[0]?.params).toContain(USER_ID);
    expect(ops[0]?.params).toContain(WORKSPACE_ID);
    expect(ops[0]?.set?.approvedById).toBe(USER_ID);
  });

  it('will not approve something already spent, or already approved', async () => {
    const { caller, ops } = makeCaller({ replies: [[{ id: APPROVAL_ID, path: 'x' }]] });
    await caller.approve({ approvalId: APPROVAL_ID });

    expect(ops[0]?.where).toContain('"ai_approvals"."consumed_at" is null');
    expect(ops[0]?.where).toContain('"ai_approvals"."approved_at" is null');
  });

  it('reports an approval that is not there as not found', async () => {
    // Same answer for absent, expired, spent and somebody else's: the id is a
    // bearer capability and the difference is a probe result.
    const { caller } = makeCaller({ replies: [[]] });
    await expect(caller.approve({ approvalId: APPROVAL_ID })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('proposing', () => {
  it('records the fingerprint of the arguments, not the arguments alone', async () => {
    // Storing only `args` would leave the binding to be recomputed at execution
    // from a column somebody could later decide to normalise.
    const args = { workspaceId: WORKSPACE_ID, id: uuid(62) };
    const { caller, ops } = makeCaller({
      replies: [[{ id: APPROVAL_ID, expiresAt: new Date() }]],
    });

    await caller.propose({ path: 'message.delete', args, risk: 'destructive' });

    expect(ops[0]?.values[0]?.fingerprint).toBe(fingerprintArgs(args));
    expect(ops[0]?.values[0]?.procedurePath).toBe('message.delete');
  });

  it('records the person the call will run as', async () => {
    const { caller, ops } = makeCaller(
      { replies: [[{ id: APPROVAL_ID, expiresAt: new Date() }]] },
      true,
    );
    await caller.propose({ path: 'message.delete', args: {}, risk: 'low' });

    // Not the agent, and not nobody: the member whose permissions bound it.
    expect(ops[0]?.values[0]?.userId).toBe(USER_ID);
    expect(ops[0]?.values[0]?.userId).not.toBe(OTHER_USER);
  });

  it('gives an approval a short life', async () => {
    const { caller, ops } = makeCaller({
      replies: [[{ id: APPROVAL_ID, expiresAt: new Date() }]],
    });
    await caller.propose({ path: 'message.delete', args: {}, risk: 'low' });

    const expiresAt = ops[0]?.values[0]?.expiresAt as Date;
    const minutes = (expiresAt.getTime() - Date.now()) / 60_000;
    // Long enough to read a diff and think; not sitting there tomorrow.
    expect(minutes).toBeGreaterThan(1);
    expect(minutes).toBeLessThanOrEqual(30);
  });

  it('refuses a risk level the metadata does not define', async () => {
    const { caller } = makeCaller({ replies: [[]] });
    await expect(
      // @ts-expect-error deliberately outside the enum
      caller.propose({ path: 'message.delete', args: {}, risk: 'catastrophic' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});

/* -------------------------------------------------------------------------- */

/**
 * One model round trip.
 *
 * The credential exists inside this procedure and nowhere else — the tool loop
 * runs outside the procedure layer and must never be handed one, so what is
 * tested here is that the key gets to the adapter and no further.
 */
describe('reaching a provider', () => {
  const KEY_ROW = {
    id: uuid(63),
    provider: 'anthropic',
    ciphertext: Buffer.from('sk-the-real-key'),
    iv: Buffer.from('iv'),
    authTag: Buffer.from('tag'),
    keyVersion: 1,
    config: null,
    monthlyBudgetUsd: null,
  };

  function gateway() {
    const seen: Array<{ provider: string; key: string }> = [];
    return {
      seen,
      ai: {
        client(provider: string, credential: { key: string }) {
          seen.push({ provider, key: credential.key });
          return {
            async complete() {
              return {
                content: [{ type: 'text' as const, text: 'done' }],
                stopReason: 'end' as const,
                usage: { inputTokens: 3, outputTokens: 4 },
                model: 'claude-x',
              };
            },
            async embed() {
              throw new Error('not used here');
            },
          };
        },
      },
    };
  }

  /** Returns the ciphertext as the plaintext, so the flow is observable. */
  const openingSealer: SecretSealer = {
    seal(): SealedSecret {
      throw new Error('sealing is not part of this procedure');
    },
    open(sealed: SealedSecret): string {
      return sealed.ciphertext.toString('utf8');
    },
  };

  function callerWith(replies: readonly (readonly Record<string, unknown>[])[]) {
    const { ai, seen } = gateway();
    const fake = createFakeDb({ role: 'member', replies });
    const ctx = { ...fakeContext(fake.db, { secrets: openingSealer }), ai } as Parameters<
      ReturnType<typeof createCallerFactory<typeof aiRouter>>
    >[0];
    return { ...fake, seen, caller: createCallerFactory(aiRouter)(ctx) };
  }

  const input = {
    provider: 'anthropic' as const,
    model: 'claude-x',
    messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'hi' }] }],
    maxTokens: 512,
  };

  it('opens the workspace’s key and hands it only to the adapter', async () => {
    const { caller, seen } = callerWith([[KEY_ROW], []]);
    const completion = await caller.complete(input);

    expect(seen).toEqual([{ provider: 'anthropic', key: 'sk-the-real-key' }]);
    expect(completion.usage).toEqual({ inputTokens: 3, outputTokens: 4 });
    // And the credential is not in what comes back.
    expect(JSON.stringify(completion)).not.toContain('sk-the-real-key');
  });

  it('records the key as used only after the provider has answered', async () => {
    // Before the round trip it would hold a row lock on `ai_keys` for the whole
    // model latency, and two turns sharing a key would run one after the other.
    const { caller, ops } = callerWith([[KEY_ROW], []]);
    await caller.complete(input);

    expect(ops[0]?.kind).toBe('select');
    expect(ops[1]?.kind).toBe('update');
    expect(ops[1]?.set?.lastUsedAt).toBeInstanceOf(Date);
  });

  it('tells the user to add a key rather than failing at a provider', async () => {
    const { caller } = callerWith([[]]);
    await expect(caller.complete(input)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  });
});

describe('the audit row', () => {
  function makeAuditCaller() {
    const fake = createFakeDb({ role: 'member', replies: [[{ id: uuid(64) }]] });
    return { ...fake, caller: createCallerFactory(aiRouter)(fakeContext(fake.db)) };
  }

  const run = {
    prompt: 'summarise #general',
    surface: 'web' as const,
    status: 'success' as const,
  };

  it('records the person the turn ran as, not whoever asked', async () => {
    // An agent acts for exactly one member, and this row is the answer to
    // "whose permissions did this write use?".
    const { caller, ops } = makeAuditCaller();
    await caller.recordRun(run);

    expect(ops[0]?.values[0]?.userId).toBe(USER_ID);
    expect(ops[0]?.values[0]?.workspaceId).toBe(WORKSPACE_ID);
  });

  it('keeps every tool call, failures included', async () => {
    // A turn's failures are most of what an audit reader wants: what did it try
    // that did not work, and did it then do something else instead.
    const { caller, ops } = makeAuditCaller();
    await caller.recordRun({
      ...run,
      toolsCalled: [
        { name: 'message_list', ok: true, durationMs: 12 },
        { name: 'message_delete', ok: false, error: 'needs approval' },
      ],
    });

    expect(ops[0]?.values[0]?.toolsCalled).toHaveLength(2);
  });

  it('defaults to unapproved, which is the row worth reading', async () => {
    // A turn that ended waiting on somebody is the case where
    // confirm-before-write actually stopped something.
    const { caller, ops } = makeAuditCaller();
    await caller.recordRun(run);
    expect(ops[0]?.values[0]?.approved).toBe(false);
  });

  it('refuses a surface it does not know', async () => {
    // The column is free text in the database, so this enum is the only thing
    // keeping "web", "Web" and "webapp" from all appearing in it.
    const { caller } = makeAuditCaller();
    await expect(
      // @ts-expect-error deliberately outside the enum
      caller.recordRun({ ...run, surface: 'telepathy' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});

/* -------------------------------------------------------------------------- */

describe('indexing for semantic search', () => {
  function makeCaller(replies: readonly (readonly Record<string, unknown>[])[]) {
    const fake = createFakeDb({ role: 'member', replies });
    return { ...fake, caller: createCallerFactory(aiRouter)(fakeContext(fake.db)) };
  }

  it('asks only for rows that have no vector yet', async () => {
    // The backfill has to be resumable: re-embedding what is already indexed
    // would spend the workspace's budget on work already paid for.
    const { caller, ops } = makeCaller([[]]);
    await caller.pendingEmbeddings({ kind: 'document' });

    expect(ops[0]?.where).toContain('"documents"."embedding" is null');
    expect(ops[0]?.where).toContain('"documents"."deleted_at" is null');
    expect(ops[0]?.params).toContain(WORKSPACE_ID);
  });

  it('builds the text to embed from title and body together', async () => {
    const { caller } = makeCaller([
      [{ id: uuid(65), a: 'Fix the importer', b: 'It drops the last row.' }],
    ]);
    const pending = await caller.pendingEmbeddings({ kind: 'document' });

    expect(pending[0]?.text).toBe('Fix the importer\n\nIt drops the last row.');
  });

  it('leaves out a part that is not there, rather than embedding a blank line', async () => {
    const { caller } = makeCaller([[{ id: uuid(65), a: 'Just a title', b: null }]]);
    const pending = await caller.pendingEmbeddings({ kind: 'document' });
    expect(pending[0]?.text).toBe('Just a title');
  });

  it('names the workspace when writing, not only the row id', async () => {
    // Tenancy is never inferred from an id alone. An indexer handed somebody
    // else's ids should write nothing, rather than leave the policy as the only
    // thing standing there.
    const { caller, ops } = makeCaller([[]]);
    await caller.storeEmbeddings({
      kind: 'document',
      model: 'text-embedding-3-small',
      entries: [{ id: uuid(65), embedding: Array(1536).fill(0.1) }],
    });

    expect(ops[0]?.where).toContain('workspace_id');
    expect(ops[0]?.where).toContain(WORKSPACE_ID);
  });

  it('records which model produced the vector', async () => {
    // Vectors from two models rank nonsense against each other, silently. A
    // re-index after a model change has to be detectable, and this is where.
    const { caller, ops } = makeCaller([[]]);
    await caller.storeEmbeddings({
      kind: 'document',
      model: 'text-embedding-3-small',
      entries: [{ id: uuid(65), embedding: Array(1536).fill(0.1) }],
    });

    expect(ops[0]?.where).toContain('text-embedding-3-small');
  });

  it('writes a whole batch in one statement', async () => {
    // It was one round trip per entry, up to a hundred, inside the procedure's
    // transaction — so the indexer's throughput was latency times batch size,
    // and a re-index held a transaction open for all of it.
    const { caller, ops } = makeCaller([[{ id: uuid(65) }, { id: uuid(66) }, { id: uuid(67) }]]);
    await caller.storeEmbeddings({
      kind: 'document',
      model: 'text-embedding-3-small',
      entries: [uuid(65), uuid(66), uuid(67)].map((id) => ({
        id,
        embedding: Array(1536).fill(0.1),
      })),
    });

    expect(ops).toHaveLength(1);
  });

  it('reports what it wrote, not what it was handed', async () => {
    // This returned the requested count regardless, so an indexer given ids
    // from another workspace was told it had indexed them — in the procedure
    // whose docstring says exactly that call must write nothing.
    const { caller } = makeCaller([[{ id: uuid(65) }]]);
    const result = await caller.storeEmbeddings({
      kind: 'document',
      model: 'text-embedding-3-small',
      entries: [uuid(65), uuid(66)].map((id) => ({ id, embedding: Array(1536).fill(0.1) })),
    });

    expect(result).toEqual({ indexed: 1, requested: 2 });
  });

  it('skips a row that has been deleted', async () => {
    // A vector on a soft-deleted row is work spent making something
    // unreachable findable.
    const { caller, ops } = makeCaller([[]]);
    await caller.storeEmbeddings({
      kind: 'document',
      model: 'text-embedding-3-small',
      entries: [{ id: uuid(65), embedding: Array(1536).fill(0.1) }],
    });

    expect(ops[0]?.where).toContain('deleted_at is null');
  });

  it('refuses a vector the column cannot hold', async () => {
    // Otherwise it arrives as a dimension mismatch from inside an insert,
    // naming a table rather than the model that produced it.
    const { caller } = makeCaller([[]]);
    await expect(
      caller.storeEmbeddings({
        kind: 'document',
        model: 'nomic-embed-text',
        entries: [{ id: uuid(65), embedding: Array(768).fill(0.1) }],
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});

describe('indexing and searching by meaning, on the server', () => {
  const OPENAI_KEY = {
    id: uuid(68),
    provider: 'openai',
    ciphertext: Buffer.from('sk-openai'),
    iv: Buffer.from('iv'),
    authTag: Buffer.from('tag'),
    keyVersion: 1,
    config: null,
    monthlyBudgetUsd: null,
  };

  const openingSealer: SecretSealer = {
    seal(): SealedSecret {
      throw new Error('sealing is not part of this procedure');
    },
    open(sealed: SealedSecret): string {
      return sealed.ciphertext.toString('utf8');
    },
  };

  function callerWith(
    replies: readonly (readonly Record<string, unknown>[])[],
    options: { gateway?: boolean } = {},
  ) {
    const embeds: Array<{ provider: string; model: string; input: string[] }> = [];
    const ai = {
      client(provider: string) {
        return {
          async complete(): Promise<never> {
            throw new Error('not used here');
          },
          async embed(request: { model: string; input: string[] }) {
            embeds.push({ provider, ...request });
            return {
              vectors: request.input.map(() => Array(1536).fill(0.1)),
              usage: { inputTokens: 1, outputTokens: 0 },
            };
          },
        };
      },
    };
    const fake = createFakeDb({ role: 'member', replies });
    const base = fakeContext(fake.db, { secrets: openingSealer });
    const ctx = (options.gateway === false ? base : { ...base, ai }) as Parameters<
      ReturnType<typeof createCallerFactory<typeof aiRouter>>
    >[0];
    return { ...fake, embeds, caller: createCallerFactory(aiRouter)(ctx) };
  }

  it('indexes with the key that can embed, skipping rows with nothing to say', async () => {
    const { caller, embeds, ops } = callerWith([
      // The default key is Anthropic, which makes no embeddings; OpenAI can.
      [
        { provider: 'anthropic', config: null },
        { provider: 'openai', config: null },
      ],
      [
        { id: uuid(65), a: 'Fix the importer', b: null },
        { id: uuid(66), a: '', b: null },
      ],
      [OPENAI_KEY],
      [], // the key marked used
      [{ id: uuid(65) }], // the vectors written
    ]);

    const result = await caller.indexBatch({ kind: 'document' });

    expect(result).toEqual({ indexed: 1, skipped: 1, more: false });
    expect(embeds).toEqual([
      {
        provider: 'openai',
        model: 'text-embedding-3-small',
        input: ['Fix the importer'],
        // The model call cannot hold a hosted function past its cap.
        signal: expect.any(AbortSignal),
      },
    ]);
    expect(ops.at(-1)?.where).toContain('text-embedding-3-small');
  });

  it('refuses to index when no key can make embeddings, before reading any rows', async () => {
    const { caller, queriesRun, embeds } = callerWith([[{ provider: 'anthropic', config: null }]]);

    await expect(caller.indexBatch({ kind: 'document' })).rejects.toMatchObject({
      cause: { code: 'CONFLICT' },
    });
    expect(queriesRun()).toBe(1);
    expect(embeds).toHaveLength(0);
  });

  it('uses the embedding model an Ollama key names', async () => {
    const { caller, embeds } = callerWith([
      [{ provider: 'ollama', config: { embeddingModel: 'mxbai-embed-large' } }],
      [{ id: uuid(65), a: 'Fix the importer', b: null }],
      [{ ...OPENAI_KEY, provider: 'ollama', config: { embeddingModel: 'mxbai-embed-large' } }],
      [],
      [{ id: uuid(65) }],
    ]);

    await caller.indexBatch({ kind: 'document' });

    expect(embeds[0]).toMatchObject({ provider: 'ollama', model: 'mxbai-embed-large' });
  });

  it('says search by meaning is unavailable without a gateway, touching nothing', async () => {
    const { caller, queriesRun } = callerWith([], { gateway: false });

    await expect(caller.searchByMeaning({ q: 'billing is broken' })).resolves.toEqual({
      available: false,
      reason: 'no_gateway',
      hits: [],
    });
    expect(queriesRun()).toBe(0);
  });

  it('says why it cannot search by meaning, instead of failing, when no key can embed', async () => {
    const { caller, embeds } = callerWith([[{ provider: 'anthropic', config: null }]]);

    await expect(caller.searchByMeaning({ q: 'billing is broken' })).resolves.toEqual({
      available: false,
      reason: 'no_embedding_key',
      hits: [],
    });
    expect(embeds).toHaveLength(0);
  });

  it('embeds the question and searches every kind with it', async () => {
    const { caller, embeds } = callerWith([
      [{ provider: 'openai', config: null }],
      [OPENAI_KEY],
      [], // the key marked used
      [], // documents
      [], // messages
    ]);

    await expect(caller.searchByMeaning({ q: 'billing is broken' })).resolves.toEqual({
      available: true,
      reason: null,
      hits: [],
    });
    expect(embeds).toEqual([
      {
        provider: 'openai',
        model: 'text-embedding-3-small',
        input: ['billing is broken'],
        // The model call cannot hold a hosted function past its cap.
        signal: expect.any(AbortSignal),
      },
    ]);
  });
});
