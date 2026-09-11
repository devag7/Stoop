import { describe, expect, it } from 'vitest';
import {
  OTHER_PROJECT_ID,
  PROJECT_ID,
  USER_ID,
  WORKSPACE_ID,
  createFakeDb,
  fakeContext,
  uuid,
} from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { customFieldRouter } from './custom-field.js';

/**
 * Custom fields, at the router level.
 *
 * `custom-field-value.test.ts` covers the typing of a value against its
 * definition. What it cannot cover is the two things only the router knows:
 *
 *  - `custom_field_values.entity_id` is polymorphic and therefore has no
 *    foreign key, so nothing in the database stops a value being written
 *    against an entity in another project — or another workspace, or one that
 *    never existed. `resolveEntity` is that boundary.
 *  - deleting a definition hard-deletes every value under it, and a value is
 *    uninterpretable once the definition that typed it is gone. The confirm
 *    gate is the only thing between one call and unrecoverable data loss.
 */

const DEFINITION_ID = uuid(70);
const ITEM_ID = uuid(71);
const DOCUMENT_ID = uuid(72);

type Definition = Record<string, unknown>;

function definition(overrides: Definition = {}): Definition {
  return {
    id: DEFINITION_ID,
    workspaceId: WORKSPACE_ID,
    projectId: null,
    entityType: 'work_item',
    key: 'severity',
    name: 'Severity',
    description: null,
    kind: 'text',
    options: [],
    settings: {},
    defaultValue: null,
    isRequired: false,
    showOnCard: false,
    position: 1024,
    createdById: USER_ID,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    deletedAt: null,
    ...overrides,
  };
}

function makeCaller(options: Parameters<typeof createFakeDb>[0] = {}) {
  const fake = createFakeDb(options);
  return { ...fake, caller: createCallerFactory(customFieldRouter)(fakeContext(fake.db)) };
}

describe('a project-scoped field only answers for its own project', () => {
  it('refuses a value on a work item from a different project', async () => {
    const { caller, queriesRun } = makeCaller({
      replies: [
        [definition({ projectId: PROJECT_ID })],
        [{ projectId: OTHER_PROJECT_ID }], // the entity, resolved
      ],
    });

    const attempt = caller.setValue({
      definitionId: DEFINITION_ID,
      entityId: ITEM_ID,
      value: 'high',
    });

    await expect(attempt).rejects.toMatchObject({
      cause: {
        code: 'CONFLICT',
        details: {
          reason: 'wrong_project',
          expectedProjectId: PROJECT_ID,
          actualProjectId: OTHER_PROJECT_ID,
        },
      },
    });
    await expect(attempt).rejects.toThrow(/defined for one project only/);

    // Rejected before the upsert, so no value row was written.
    expect(queriesRun()).toBe(2);
  });

  it('accepts a value on a work item that is in the field’s project', async () => {
    const { caller, ops } = makeCaller({
      replies: [
        [definition({ projectId: PROJECT_ID })],
        [{ projectId: PROJECT_ID }],
        [], // the upsert
      ],
    });

    await expect(
      caller.setValue({ definitionId: DEFINITION_ID, entityId: ITEM_ID, value: 'high' }),
    ).resolves.toEqual({ definitionId: DEFINITION_ID, entityId: ITEM_ID, value: 'high' });

    expect(ops[2]?.kind).toBe('insert');
    expect(ops[2]?.onConflict).toBe('update');
    expect(ops[2]?.values[0]).toMatchObject({
      workspaceId: WORKSPACE_ID,
      definitionId: DEFINITION_ID,
      entityType: 'work_item',
      entityId: ITEM_ID,
      value: 'high',
    });
  });

  it('lets a workspace-wide field answer for a work item in any project', async () => {
    const { caller } = makeCaller({
      replies: [[definition({ projectId: null })], [{ projectId: OTHER_PROJECT_ID }], []],
    });

    await expect(
      caller.setValue({ definitionId: DEFINITION_ID, entityId: ITEM_ID, value: 'high' }),
    ).resolves.toMatchObject({ value: 'high' });
  });
});

describe('resolving the polymorphic entity', () => {
  it('reports an entity that does not exist in this workspace as not found', async () => {
    // `entity_id` has no foreign key. Without this lookup, a value would be
    // happily stored against an id from another tenant.
    const { caller, ops, queriesRun } = makeCaller({
      replies: [[definition()], []],
    });

    const attempt = caller.setValue({
      definitionId: DEFINITION_ID,
      entityId: ITEM_ID,
      value: 'high',
    });

    await expect(attempt).rejects.toMatchObject({ cause: { code: 'NOT_FOUND' } });
    await expect(attempt).rejects.toThrow(/work item/);

    expect(ops[1]?.table).toBe('work_items');
    expect(ops[1]?.params).toContain(WORKSPACE_ID);
    expect(queriesRun()).toBe(2);
  });

  it('looks in the table the definition’s entityType names, not always work_items', async () => {
    const { caller, ops } = makeCaller({
      replies: [[definition({ entityType: 'document' })], [{ projectId: PROJECT_ID }], []],
    });

    await caller.setValue({ definitionId: DEFINITION_ID, entityId: DOCUMENT_ID, value: 'high' });

    expect(ops[1]?.table).toBe('documents');
    expect(ops[1]?.params).toContain(DOCUMENT_ID);
    expect(ops[2]?.values[0]?.entityType).toBe('document');
  });

  it('rejects a value of the wrong shape before it reaches the entity’s row', async () => {
    const { caller } = makeCaller({
      replies: [[definition({ kind: 'number' })], [{ projectId: PROJECT_ID }]],
    });

    await expect(
      caller.setValue({ definitionId: DEFINITION_ID, entityId: ITEM_ID, value: 'high' }),
    ).rejects.toMatchObject({
      cause: { code: 'CONFLICT', details: { code: 'VALIDATION_FAILED' } },
    });
  });
});

describe('customField.delete', () => {
  it('refuses without confirmation once the field holds values, and says how many', async () => {
    const { caller, queriesRun } = makeCaller({
      replies: [[definition()], [{ values: 12 }]],
    });

    const attempt = caller.delete({ id: DEFINITION_ID });

    await expect(attempt).rejects.toMatchObject({
      cause: {
        code: 'CONFLICT',
        details: { reason: 'confirmation_required', valueCount: 12, key: 'severity' },
      },
    });
    await expect(attempt).rejects.toThrow(/holds 12 values, which will be destroyed/);
    await expect(attempt).rejects.toThrow(/confirm: true/);

    // Nothing was deleted while the caller thinks about it.
    expect(queriesRun()).toBe(2);
  });

  it('uses the singular for a single value', async () => {
    const { caller } = makeCaller({ replies: [[definition()], [{ values: 1 }]] });

    await expect(caller.delete({ id: DEFINITION_ID })).rejects.toThrow(/holds 1 value, which/);
  });

  it('goes through once confirmed, and reports what it destroyed', async () => {
    const { caller, ops } = makeCaller({
      replies: [
        [definition()],
        [{ values: 12 }],
        [], // the values
        [], // the definition
      ],
    });

    await expect(caller.delete({ id: DEFINITION_ID, confirm: true })).resolves.toEqual({
      id: DEFINITION_ID,
      deletedValues: 12,
    });

    // Values are hard-deleted; the definition row is kept so audit entries that
    // name it still resolve.
    expect(ops[2]?.kind).toBe('delete');
    expect(ops[2]?.table).toBe('custom_field_values');
    expect(ops[2]?.params).toContain(WORKSPACE_ID);
    expect(ops[3]?.kind).toBe('update');
    expect(ops[3]?.set?.deletedAt).toBeInstanceOf(Date);
  });

  it('does not ask for confirmation when nothing would be destroyed', async () => {
    const { caller } = makeCaller({
      replies: [[definition()], [{ values: 0 }], [], []],
    });

    await expect(caller.delete({ id: DEFINITION_ID })).resolves.toEqual({
      id: DEFINITION_ID,
      deletedValues: 0,
    });
  });

  it('reports a definition from another workspace as not found', async () => {
    const { caller, ops, queriesRun } = makeCaller({ replies: [[]] });

    await expect(caller.delete({ id: DEFINITION_ID, confirm: true })).rejects.toMatchObject({
      cause: { code: 'NOT_FOUND' },
    });

    expect(ops[0]?.params).toContain(WORKSPACE_ID);
    expect(ops[0]?.where).toContain('"custom_field_definitions"."deleted_at" is null');
    expect(queriesRun()).toBe(1);
  });
});

describe('customField.clearValue', () => {
  it('refuses on a required field, which is the state the validator exists to prevent', async () => {
    const { caller, queriesRun } = makeCaller({
      replies: [[definition({ isRequired: true })]],
    });

    await expect(
      caller.clearValue({ definitionId: DEFINITION_ID, entityId: ITEM_ID }),
    ).rejects.toMatchObject({
      cause: { code: 'CONFLICT', details: { reason: 'field_required', key: 'severity' } },
    });
    expect(queriesRun()).toBe(1);
  });

  it('reports honestly when there was nothing to clear', async () => {
    const { caller } = makeCaller({ replies: [[definition()], []] });

    await expect(
      caller.clearValue({ definitionId: DEFINITION_ID, entityId: ITEM_ID }),
    ).resolves.toEqual({ definitionId: DEFINITION_ID, entityId: ITEM_ID, cleared: false });
  });
});

describe('customField.values', () => {
  it('reads the answers on an entity once it is proven to be in this workspace', async () => {
    const updatedAt = new Date('2026-01-02');
    const { caller, ops } = makeCaller({
      replies: [
        [{ projectId: PROJECT_ID }], // the entity, resolved
        [{ definitionId: DEFINITION_ID, value: 'high', updatedAt }],
      ],
    });

    await expect(caller.values({ entityId: ITEM_ID })).resolves.toEqual({
      values: [{ definitionId: DEFINITION_ID, value: 'high', updatedAt }],
    });

    expect(ops[0]?.table).toBe('work_items');
    expect(ops[1]?.params).toContain(WORKSPACE_ID);
    expect(ops[1]?.params).toContain(ITEM_ID);
  });

  it('reports an entity outside the workspace as not found, not as having no values', async () => {
    const { caller, queriesRun } = makeCaller({ replies: [[]] });

    await expect(caller.values({ entityId: ITEM_ID })).rejects.toMatchObject({
      cause: { code: 'NOT_FOUND' },
    });
    expect(queriesRun()).toBe(1);
  });
});
