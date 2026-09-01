import type { CustomFieldKind, CustomFieldOption, CustomFieldSettings } from '@sprintwire/db';
import { z } from 'zod';

/**
 * Typing a custom field's value against its definition.
 *
 * A custom field value is `jsonb` — the database will accept anything. The
 * definition's `kind` is the only thing that says what the column actually
 * means, so this module is where that meaning is enforced. Skip it and a number
 * field quietly accumulates strings, a select field accumulates options that no
 * longer exist, and every reader downstream (roll-ups, filters, exports, the AI)
 * has to defend itself against shapes that should never have been stored.
 *
 * The schema is derived per definition rather than written per kind at the call
 * site, so validation, the error message, and the stored shape cannot disagree.
 */

/** The parts of a definition that decide what a valid value looks like. */
export interface FieldSpec {
  /** Machine key. Named in every failure so the caller knows which field broke. */
  key: string;
  name: string;
  kind: CustomFieldKind;
  options: CustomFieldOption[];
  settings: CustomFieldSettings;
  isRequired: boolean;
}

export type ValidationResult =
  | { ok: true; value: unknown }
  | { ok: false; key: string; issues: string[] };

const MAX_TEXT = 2_000;
const MAX_LONG_TEXT = 100_000;
const MAX_ARRAY = 50;

/**
 * Zod schema for the *present* value of a field — null handling is the caller's
 * job in `validateFieldValue`, because "required" is a property of the field
 * rather than of the value's shape.
 */
export function buildValueSchema(field: FieldSpec): z.ZodType {
  const { settings } = field;
  const optionIds = field.options.map((o) => o.id);

  const numeric = () => {
    let schema = z.number().finite();
    if (typeof settings.min === 'number') schema = schema.min(settings.min);
    if (typeof settings.max === 'number') schema = schema.max(settings.max);
    return schema;
  };

  const optionId = () =>
    z.string().refine((v) => optionIds.includes(v), {
      message: optionIds.length
        ? `must be one of the configured options: ${describeOptions(field.options)}`
        : 'has no options configured yet, so no value can be selected',
    });

  switch (field.kind) {
    case 'text':
      return z.string().max(MAX_TEXT);
    case 'long_text':
      return z.string().max(MAX_LONG_TEXT);
    case 'number':
    case 'currency':
      return numeric();
    case 'boolean':
      return z.boolean();
    case 'date':
      return z.string().date();
    case 'datetime':
      return z.string().datetime({ offset: true });
    case 'select':
      return optionId();
    case 'multi_select':
      return z
        .array(optionId())
        .max(MAX_ARRAY)
        .refine((v) => new Set(v).size === v.length, { message: 'must not repeat an option' });
    case 'user':
      return z.string().uuid();
    case 'url':
      return z.string().url();
    case 'email':
      return z.string().email();
    case 'files':
      return z.array(z.string().uuid()).max(MAX_ARRAY);
    case 'relation':
      // `allowMultiple` is the only setting that changes a relation's shape, so
      // it is read here rather than being a second kind.
      return settings.allowMultiple === true
        ? z.array(z.string().uuid()).max(MAX_ARRAY)
        : z.string().uuid();
    default: {
      // Exhaustive: a new kind in the enum must be given a shape here, and the
      // compiler says so before it can reach the database.
      const never: never = field.kind;
      throw new Error(`No value schema for custom field kind ${String(never)}`);
    }
  }
}

/**
 * Check one value against one definition.
 *
 * Returns rather than throws: `setValues` validates a whole batch and reports
 * every offending field at once, which is what lets a caller — or the agent —
 * fix all of them in a single retry instead of one per round trip.
 */
export function validateFieldValue(field: FieldSpec, value: unknown): ValidationResult {
  if (isEmpty(field, value)) {
    if (field.isRequired) {
      return { ok: false, key: field.key, issues: [`"${field.name}" is required.`] };
    }
    return { ok: true, value: null };
  }

  const parsed = buildValueSchema(field).safeParse(value);
  if (parsed.success) return { ok: true, value: parsed.data };

  return {
    ok: false,
    key: field.key,
    issues: parsed.error.issues.map((issue) => describeIssue(field, issue, value)),
  };
}

/**
 * Empty means "no answer", and what counts depends on the kind: an empty array
 * is no answer for a multi-select, but `false` and `0` are real answers and
 * must not be swept into this branch.
 */
function isEmpty(field: FieldSpec, value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string' && value.trim() === '') return true;
  if (Array.isArray(value) && value.length === 0) {
    return field.kind === 'multi_select' || field.kind === 'files' || field.kind === 'relation';
  }
  return false;
}

/** A message that names the field and says what would have been accepted. */
function describeIssue(field: FieldSpec, issue: z.core.$ZodIssue, root: unknown): string {
  const at = issue.path.length ? ` (item ${issue.path.join('.')})` : '';

  if (issue.code === 'invalid_type') {
    const actual = describeActual(valueAt(root, issue.path));
    return `"${field.name}"${at} is a ${field.kind} field and expected ${issue.expected}, but got ${actual}.`;
  }

  return `"${field.name}"${at} ${issue.message}.`;
}

/**
 * Zod 4 does not carry the offending input on the issue unless the schema opts
 * in globally, so it is read back off the value along the issue's path. Saying
 * only "expected number" without saying what arrived is what makes a caller
 * guess at coercion.
 */
function valueAt(root: unknown, path: readonly PropertyKey[]): unknown {
  let current = root;
  for (const step of path) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<PropertyKey, unknown>)[step];
  }
  return current;
}

function describeActual(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'nothing';
  if (Array.isArray(value)) return 'an array';
  return `a ${typeof value}`;
}

function describeOptions(options: CustomFieldOption[]): string {
  return options.map((o) => `${o.id} (${o.label})`).join(', ');
}
