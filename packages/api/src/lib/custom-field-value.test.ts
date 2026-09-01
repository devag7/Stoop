import type { CustomFieldKind } from '@sprintwire/db';
import { describe, expect, it } from 'vitest';
import { type FieldSpec, validateFieldValue } from './custom-field-value.js';

/**
 * Custom field values are `jsonb`. The database will store whatever it is
 * handed, so nothing but this validator stands between a number field and a
 * column full of strings — and a wrong value does not fail loudly at write
 * time, it fails months later in a roll-up nobody can explain.
 *
 * Every kind in `custom_field_kind` is exercised here, positively and
 * negatively, and the negative cases assert the field is named: an unhelpful
 * rejection is what makes callers reach for a coercion instead of a fix.
 */

function field(overrides: Partial<FieldSpec> & { kind: CustomFieldKind }): FieldSpec {
  return {
    key: 'severity',
    name: 'Severity',
    options: [],
    settings: {},
    isRequired: false,
    ...overrides,
  };
}

const SELECT_OPTIONS = [
  { id: 'low', label: 'Low', position: 0 },
  { id: 'high', label: 'High', position: 1 },
];

/** [kind, a value it must accept, a value it must reject]. */
const CASES: [CustomFieldKind, unknown, unknown][] = [
  ['text', 'a short note', 42],
  ['long_text', 'paragraphs and paragraphs', true],
  ['number', 7, '7'],
  ['currency', 19.99, '19.99'],
  ['boolean', false, 'false'],
  ['date', '2026-03-14', '14/03/2026'],
  ['datetime', '2026-03-14T09:30:00Z', '2026-03-14 09:30'],
  ['user', '3f1c2b4e-5d6a-4f8b-9c0d-1e2f3a4b5c6d', 'devagarwalla'],
  ['url', 'https://example.com/spec', 'not a url'],
  ['email', 'dev@example.com', 'dev at example.com'],
  ['files', ['3f1c2b4e-5d6a-4f8b-9c0d-1e2f3a4b5c6d'], ['not-a-uuid']],
  ['relation', '3f1c2b4e-5d6a-4f8b-9c0d-1e2f3a4b5c6d', 12345],
];

describe('every field kind', () => {
  for (const [kind, good, bad] of CASES) {
    it(`${kind} accepts its own shape and rejects a foreign one`, () => {
      const spec = field({ kind });
      expect(validateFieldValue(spec, good)).toMatchObject({ ok: true, value: good });

      const rejected = validateFieldValue(spec, bad);
      expect(rejected.ok).toBe(false);
      if (rejected.ok) return;
      expect(rejected.key).toBe('severity');
      // The message names the field. A caller that cannot tell which of ten
      // fields was wrong will guess, and guessing is how bad data gets in.
      expect(rejected.issues.join(' ')).toContain('Severity');
    });
  }
});

describe('number', () => {
  it('rejects a numeric string rather than coercing it', () => {
    const rejected = validateFieldValue(field({ kind: 'number' }), '7');
    expect(rejected.ok).toBe(false);
    if (rejected.ok) return;
    expect(rejected.issues[0]).toMatch(/expected number, but got a string/);
  });

  it('honours min and max from settings', () => {
    const spec = field({ kind: 'number', settings: { min: 1, max: 10 } });
    expect(validateFieldValue(spec, 5).ok).toBe(true);
    expect(validateFieldValue(spec, 0).ok).toBe(false);
    expect(validateFieldValue(spec, 11).ok).toBe(false);
  });

  it('treats zero as an answer, not as an empty value', () => {
    const spec = field({ kind: 'number', isRequired: true });
    expect(validateFieldValue(spec, 0)).toMatchObject({ ok: true, value: 0 });
  });
});

describe('boolean', () => {
  it('treats false as an answer, not as an empty value', () => {
    const spec = field({ kind: 'boolean', isRequired: true });
    expect(validateFieldValue(spec, false)).toMatchObject({ ok: true, value: false });
  });
});

describe('select', () => {
  const spec = field({ kind: 'select', options: SELECT_OPTIONS });

  it('accepts a configured option id', () => {
    expect(validateFieldValue(spec, 'high')).toMatchObject({ ok: true, value: 'high' });
  });

  it('rejects an option that is not on the list, and says what is', () => {
    const rejected = validateFieldValue(spec, 'critical');
    expect(rejected.ok).toBe(false);
    if (rejected.ok) return;
    expect(rejected.issues[0]).toContain('low (Low)');
    expect(rejected.issues[0]).toContain('high (High)');
  });

  it('rejects a label where an id was required', () => {
    // "High" is what the user sees; "high" is what is stored. Accepting both
    // would put two spellings of one answer in the column.
    expect(validateFieldValue(spec, 'High').ok).toBe(false);
  });

  it('rejects everything while no options are configured', () => {
    const empty = field({ kind: 'select' });
    const rejected = validateFieldValue(empty, 'anything');
    expect(rejected.ok).toBe(false);
    if (rejected.ok) return;
    expect(rejected.issues[0]).toContain('no options configured');
  });
});

describe('multi_select', () => {
  const spec = field({ kind: 'multi_select', options: SELECT_OPTIONS });

  it('accepts a list of configured ids', () => {
    expect(validateFieldValue(spec, ['low', 'high'])).toMatchObject({ ok: true });
  });

  it('names the offending item when one entry is unknown', () => {
    const rejected = validateFieldValue(spec, ['low', 'critical']);
    expect(rejected.ok).toBe(false);
    if (rejected.ok) return;
    expect(rejected.issues[0]).toContain('item 1');
  });

  it('rejects a repeated option', () => {
    expect(validateFieldValue(spec, ['low', 'low']).ok).toBe(false);
  });

  it('rejects a bare string where a list was required', () => {
    expect(validateFieldValue(spec, 'low').ok).toBe(false);
  });
});

describe('relation', () => {
  const id = '3f1c2b4e-5d6a-4f8b-9c0d-1e2f3a4b5c6d';

  it('takes a list only when allowMultiple is set', () => {
    const single = field({ kind: 'relation' });
    const multiple = field({ kind: 'relation', settings: { allowMultiple: true } });

    expect(validateFieldValue(single, [id]).ok).toBe(false);
    expect(validateFieldValue(multiple, [id]).ok).toBe(true);
    expect(validateFieldValue(multiple, id).ok).toBe(false);
  });
});

describe('required fields', () => {
  it('rejects null', () => {
    const rejected = validateFieldValue(field({ kind: 'text', isRequired: true }), null);
    expect(rejected.ok).toBe(false);
    if (rejected.ok) return;
    expect(rejected.issues[0]).toBe('"Severity" is required.');
  });

  it('rejects undefined and whitespace, which are the same non-answer', () => {
    const spec = field({ kind: 'text', isRequired: true });
    expect(validateFieldValue(spec, undefined).ok).toBe(false);
    expect(validateFieldValue(spec, '   ').ok).toBe(false);
  });

  it('rejects an empty list for a multi_select', () => {
    const spec = field({ kind: 'multi_select', options: SELECT_OPTIONS, isRequired: true });
    expect(validateFieldValue(spec, []).ok).toBe(false);
  });
});

describe('optional fields', () => {
  it('normalise an absent answer to null', () => {
    const spec = field({ kind: 'select', options: SELECT_OPTIONS });
    expect(validateFieldValue(spec, null)).toEqual({ ok: true, value: null });
    expect(validateFieldValue(spec, undefined)).toEqual({ ok: true, value: null });
    expect(validateFieldValue(spec, '')).toEqual({ ok: true, value: null });
  });
});
