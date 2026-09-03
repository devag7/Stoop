import { describe, expect, it } from 'vitest';

import { canonicalJson, fingerprintArgs } from './approvals.js';

/**
 * The binding between an approval and one exact call.
 *
 * These look like tests of a hash function, and they are not. Every case here
 * is a way two calls could be treated as the same one — which would mean a user
 * approving one change and a different change running — or as different ones,
 * which would refuse a call the user did approve because it crossed a wire on
 * the way. Both are silent in production.
 */
describe('canonicalJson', () => {
  it('does not care what order the keys were written in', () => {
    // A model emits arguments in whatever order it emits them; the proposal and
    // the call are built at different moments by different code.
    expect(canonicalJson({ b: 1, a: 2 })).toBe(canonicalJson({ a: 2, b: 1 }));
  });

  it('sorts nested keys too', () => {
    expect(canonicalJson({ outer: { z: 1, a: 2 } })).toBe(canonicalJson({ outer: { a: 2, z: 1 } }));
  });

  it('keeps array order, because array order is meaning', () => {
    // `["todo","done"]` and `["done","todo"]` are different instructions.
    expect(canonicalJson(['a', 'b'])).not.toBe(canonicalJson(['b', 'a']));
  });

  it('treats an absent property and an explicit undefined as the same', () => {
    // The proposal has been through JSON, where `undefined` does not survive.
    // The real call may still carry it from a client that spread an optional
    // field. Refusing that pair would refuse a call identical in every way that
    // reaches the database.
    expect(canonicalJson({ a: 1, b: undefined })).toBe(canonicalJson({ a: 1 }));
  });

  it('renders a Date the way the wire does', () => {
    const when = new Date('2026-03-03T00:00:00.000Z');
    expect(canonicalJson({ due: when })).toBe(canonicalJson({ due: when.toISOString() }));
  });

  it('keeps null distinct from absent', () => {
    // Clearing an assignee and leaving it alone are different requests.
    expect(canonicalJson({ assigneeId: null })).not.toBe(canonicalJson({}));
  });
});

describe('fingerprintArgs', () => {
  it('is the same for arguments that differ only in key order', () => {
    expect(fingerprintArgs({ title: 'a', id: 'b' })).toBe(fingerprintArgs({ id: 'b', title: 'a' }));
  });

  it('changes when any value changes', () => {
    expect(fingerprintArgs({ title: 'Sprint plan' })).not.toBe(
      fingerprintArgs({ title: 'Sprint plan ' }),
    );
  });

  it('changes when a field is added', () => {
    // Approving `{ id }` must not authorise `{ id, hard: true }`.
    expect(fingerprintArgs({ id: 'x' })).not.toBe(fingerprintArgs({ id: 'x', hard: true }));
  });

  it('does not confuse a number with its string', () => {
    expect(fingerprintArgs({ n: 1 })).not.toBe(fingerprintArgs({ n: '1' }));
  });
});
