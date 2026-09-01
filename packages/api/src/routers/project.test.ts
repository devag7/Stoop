import { describe, expect, it } from 'vitest';
import { PROJECT_ID, WORKSPACE_ID, createFakeDb, fakeContext, uuid } from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { deriveKey, projectRouter, uniqueKey } from './project.js';

/**
 * Projects.
 *
 * The project key is the part that cannot be fixed later: it is baked into
 * every identifier the project ever issues, so a key that is reused, or one
 * that fails `KEY_PATTERN`, is a permanent defect rather than a bad afternoon.
 * The other half of `create` is the seeded workflow — a project whose states
 * are missing or whose default is ambiguous cannot place a new work item.
 */

function makeCaller(options: Parameters<typeof createFakeDb>[0] = {}) {
  const fake = createFakeDb(options);
  return { ...fake, caller: createCallerFactory(projectRouter)(fakeContext(fake.db)) };
}

/** Answer the states insert from the rows it was actually asked to write. */
const echoStates = (op: { values: Record<string, unknown>[] }) =>
  op.values.map((value, i) => ({
    id: uuid(100 + i),
    name: value.name,
    isDefault: value.isDefault,
  }));

describe('deriveKey', () => {
  it('abbreviates a multi-word name to its initials', () => {
    expect(deriveKey('Design System')).toBe('DS');
    expect(deriveKey('Core Platform Infrastructure')).toBe('CPI');
  });

  it('truncates a single word rather than reducing it to one letter', () => {
    // "Platform" -> "P" would be a one-character key, which no identifier can
    // carry and which `KEY_PATTERN` rejects outright.
    expect(deriveKey('Platform')).toBe('PLATF');
    expect(deriveKey('Go')).toBe('GO');
  });

  it('never exceeds the five-character budget', () => {
    expect(deriveKey('Alpha Beta Gamma Delta Epsilon Zeta')).toBe('ABGDE');
    expect(deriveKey('Extraordinarily Long Single')).toHaveLength(3);
  });

  it('produces a usable key from a name that is barely a name', () => {
    // Every result has to satisfy /^[A-Z0-9]{2,5}$/ — including for input that
    // carries almost no letters.
    for (const name of ['A', '!!!', '  ', 'a-b', '2fa setup']) {
      expect(deriveKey(name)).toMatch(/^[A-Z0-9]{2,5}$/);
    }
    expect(deriveKey('!!!')).toBe('PROJ');
  });
});

describe('uniqueKey', () => {
  it('returns the base when nothing has claimed it', () => {
    expect(uniqueKey('ENG', new Set())).toBe('ENG');
  });

  it('suffixes past a collision', () => {
    expect(uniqueKey('ENG', new Set(['ENG']))).toBe('ENG2');
    expect(uniqueKey('ENG', new Set(['ENG', 'ENG2', 'ENG3']))).toBe('ENG4');
  });

  it('shortens the base so the suffix still fits in five characters', () => {
    expect(uniqueKey('PLATF', new Set(['PLATF']))).toBe('PLAT2');

    // Every candidate it would have tried up to 99 is already gone, so the
    // three-digit suffix has to eat one more character of the base.
    const taken = new Set(['PLATF']);
    for (let n = 2; n < 100; n++) {
      const suffix = String(n);
      taken.add(`${'PLATF'.slice(0, 5 - suffix.length)}${suffix}`);
    }
    expect(uniqueKey('PLATF', taken)).toBe('PL100');
  });

  it('never returns a key the project key pattern would reject', () => {
    const taken = new Set(['ENG']);
    for (let n = 0; n < 40; n++) {
      const key = uniqueKey('ENG', taken);
      expect(key).toMatch(/^[A-Z0-9]{2,5}$/);
      taken.add(key);
    }
  });
});

describe('project.create', () => {
  it('derives the key from the name and seeds the workflow in one transaction', async () => {
    const { caller, ops } = makeCaller({
      replies: [
        [], // no existing keys
        [], // no existing projects to sort after
        [{ id: PROJECT_ID, key: 'DS' }],
        echoStates,
      ],
    });

    const created = await caller.create({ name: 'Design System' });

    expect(created.key).toBe('DS');
    expect(ops[2]?.values[0]).toMatchObject({ key: 'DS', workspaceId: WORKSPACE_ID });
    expect(created.states).toHaveLength(5);
  });

  it('deduplicates against soft-deleted projects, whose keys are still reserved', async () => {
    // A soft-deleted project keeps its row and therefore keeps its slot in
    // `projects_workspace_key_uq`. Recycling the key would make every
    // identifier it ever issued ambiguous.
    const { caller, ops } = makeCaller({
      replies: [
        [{ key: 'DS' }], // the row of a project that was deleted last month
        [],
        [{ id: PROJECT_ID, key: 'DS2' }],
        echoStates,
      ],
    });

    const created = await caller.create({ name: 'Design System' });

    expect(created.key).toBe('DS2');
    expect(ops[2]?.values[0]?.key).toBe('DS2');
    // The dedup query deliberately does NOT filter deleted rows out.
    expect(ops[0]?.where).not.toContain('"projects"."deleted_at" is null');
    expect(ops[0]?.params).toContain(WORKSPACE_ID);
  });

  it('refuses an explicitly supplied key that is already taken', async () => {
    const { caller, queriesRun } = makeCaller({ replies: [[{ key: 'ENG' }]] });

    await expect(caller.create({ name: 'Engineering', key: 'ENG' })).rejects.toMatchObject({
      cause: { code: 'CONFLICT', details: { key: 'ENG' } },
    });
    // Nothing was written; the caller is told to choose, not silently renamed.
    expect(queriesRun()).toBe(1);
  });

  it('seeds one state per group with exactly one of them default', async () => {
    const { caller, ops } = makeCaller({
      replies: [[], [], [{ id: PROJECT_ID, key: 'DS' }], echoStates],
    });

    await caller.create({ name: 'Design System' });

    const seeded = ops[3]?.values ?? [];
    expect(seeded.map((s) => s.name)).toEqual([
      'Backlog',
      'Todo',
      'In Progress',
      'Done',
      'Cancelled',
    ]);
    expect(seeded.map((s) => s.group)).toEqual([
      'backlog',
      'unstarted',
      'started',
      'completed',
      'cancelled',
    ]);

    // Exactly one, and it is Todo: a project with two defaults places new work
    // non-deterministically, and one with none cannot place it at all.
    const defaults = seeded.filter((s) => s.isDefault === true);
    expect(defaults).toHaveLength(1);
    expect(defaults[0]?.name).toBe('Todo');
  });

  it('spreads the seeded positions so the first column drags need no rebalance', async () => {
    const { caller, ops } = makeCaller({
      replies: [[], [], [{ id: PROJECT_ID, key: 'DS' }], echoStates],
    });

    await caller.create({ name: 'Design System' });

    expect((ops[3]?.values ?? []).map((s) => s.position)).toEqual([1024, 2048, 3072, 4096, 5120]);
  });

  it('files every seeded state under the workspace it was created in', async () => {
    const { caller, ops } = makeCaller({
      replies: [[], [], [{ id: PROJECT_ID, key: 'DS' }], echoStates],
    });

    await caller.create({ name: 'Design System' });

    for (const state of ops[3]?.values ?? []) {
      expect(state).toMatchObject({ workspaceId: WORKSPACE_ID, projectId: PROJECT_ID });
    }
  });
});

describe('project.delete', () => {
  it('soft-deletes, so the key stays reserved and old identifiers keep resolving', async () => {
    const { caller, ops } = makeCaller({ replies: [[{ id: PROJECT_ID }]] });

    await expect(caller.delete({ id: PROJECT_ID })).resolves.toEqual({ id: PROJECT_ID });

    expect(ops[0]?.kind).toBe('update');
    expect(ops[0]?.set?.deletedAt).toBeInstanceOf(Date);
    expect(ops[0]?.params).toContain(WORKSPACE_ID);
  });
});
