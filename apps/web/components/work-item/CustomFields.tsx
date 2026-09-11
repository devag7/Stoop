'use client';

import { trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import { useEffect, useRef, useState } from 'react';

/**
 * The fields a workspace added to its tasks, answered in place.
 *
 * Definitions and values have been in the API since the schema was written —
 * the assistant could set a severity, a person could not even see one. Each
 * control writes on its own, like the rest of the panel. Emptying a field clears
 * the answer rather than storing an empty one, so "not answered" stays one
 * state instead of two that look the same.
 *
 * `files` and `relation` need pickers this panel does not have yet, so they say
 * where to set them instead of showing a box that cannot hold a real value.
 */

interface Option {
  id: string;
  label: string;
}

interface Definition {
  id: string;
  name: string;
  kind: string;
  isRequired: boolean;
  options: Option[];
}

export function CustomFields({
  workspaceId,
  projectId,
  workItemId,
}: {
  workspaceId: string | undefined;
  projectId: string;
  workItemId: string;
}) {
  const utils = trpc.useUtils();
  const enabled = Boolean(workspaceId);

  const fields = trpc.customField.list.useQuery({ workspaceId, projectId }, { enabled });
  const values = trpc.customField.values.useQuery(
    { workspaceId, entityId: workItemId },
    { enabled },
  );
  const people = trpc.workspace.members.useQuery({ workspaceId }, { enabled });

  const refresh = async () => {
    await utils.customField.values.invalidate({ entityId: workItemId });
  };
  const set = trpc.customField.setValue.useMutation({ onSuccess: refresh });
  const clear = trpc.customField.clearValue.useMutation({ onSuccess: refresh });

  const definitions = fields.data?.definitions ?? [];
  if (definitions.length === 0) return null;

  const current = new Map((values.data?.values ?? []).map((row) => [row.definitionId, row.value]));
  const members = people.data?.members ?? [];
  const error = set.error ?? clear.error;

  const write = (definitionId: string, value: unknown) => {
    if (!workspaceId) return;
    const empty = value === null || value === '' || (Array.isArray(value) && value.length === 0);
    if (empty) clear.mutate({ workspaceId, definitionId, entityId: workItemId });
    else set.mutate({ workspaceId, definitionId, entityId: workItemId, value });
  };

  return (
    <div className="flex flex-col gap-2.5">
      {definitions.map((field) => (
        // The same label/value row as the fields above them, so a project's
        // own fields read as part of the task rather than a second form. Long
        // text keeps the full width under its label.
        <div
          className={
            field.kind === 'long_text'
              ? 'grid grid-cols-1 gap-y-1.5 pt-1.5'
              : 'grid min-h-8 grid-cols-[84px_minmax(0,1fr)] items-center gap-x-3'
          }
          key={field.id}
        >
          <span className="truncate font-bold text-secondary text-xs" title={field.name}>
            {field.name}
            {field.isRequired ? <span className="text-danger"> *</span> : null}
          </span>
          {/* Offset by the glyph slot the built-in fields have, so values line up. */}
          <div className={field.kind === 'long_text' ? 'min-w-0' : 'min-w-0 pl-[22px]'}>
            <FieldInput
              field={field}
              members={members}
              onChange={(value) => write(field.id, value)}
              value={current.get(field.id) ?? null}
            />
          </div>
        </div>
      ))}
      {error ? <p className="text-danger text-xs">{error.message}</p> : null}
    </div>
  );
}

function FieldInput({
  field,
  value,
  members,
  onChange,
}: {
  field: Definition;
  value: unknown;
  members: Array<{ userId: string; name: string }>;
  onChange: (value: unknown) => void;
}) {
  const text = typeof value === 'string' ? value : '';

  switch (field.kind) {
    case 'text':
    case 'url':
    case 'email':
      return (
        <BlurInput
          ariaLabel={field.name}
          onCommit={(next) => onChange(next.trim())}
          type={field.kind === 'text' ? 'text' : field.kind}
          value={text}
        />
      );

    case 'long_text':
      return (
        <BlurInput
          ariaLabel={field.name}
          multiline
          onCommit={(next) => onChange(next.trim())}
          value={text}
        />
      );

    case 'number':
    case 'currency':
      return (
        <BlurInput
          ariaLabel={field.name}
          onCommit={(next) => onChange(next.trim() === '' ? null : Number(next))}
          type="number"
          value={typeof value === 'number' ? String(value) : ''}
        />
      );

    case 'boolean':
      // Unticking stores `false`, which is an answer: "does this need a
      // migration — no" is not the same as nobody having said.
      return (
        <label className="flex items-center gap-2 text-secondary text-xs">
          <input
            aria-label={field.name}
            checked={value === true}
            onChange={(event) => onChange(event.target.checked)}
            type="checkbox"
          />
          {value === true ? 'Yes' : value === false ? 'No' : 'Not answered'}
        </label>
      );

    case 'date':
      return (
        <input
          aria-label={field.name}
          className={inputClass}
          onChange={(event) => onChange(event.target.value || null)}
          type="date"
          value={text}
        />
      );

    case 'datetime':
      return (
        <input
          aria-label={field.name}
          className={inputClass}
          onChange={(event) =>
            onChange(event.target.value ? new Date(event.target.value).toISOString() : null)
          }
          type="datetime-local"
          value={text ? localInputValue(new Date(text)) : ''}
        />
      );

    case 'select':
      return (
        <select
          aria-label={field.name}
          className={inputClass}
          onChange={(event) => onChange(event.target.value || null)}
          value={text}
        >
          <option value="">Not set</option>
          {field.options.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      );

    case 'multi_select': {
      const chosen = Array.isArray(value) ? (value as string[]) : [];
      return (
        <div className="flex flex-wrap gap-1">
          {field.options.map((option) => {
            const on = chosen.includes(option.id);
            return (
              <button
                aria-pressed={on}
                className={cn(
                  'rounded-full border px-2 py-0.5 text-2xs transition-colors duration-fast ease-out',
                  on
                    ? 'border-border-accent bg-accent-subtle text-accent-subtle-text'
                    : 'border-border-subtle text-secondary hover:text-primary',
                )}
                key={option.id}
                onClick={() =>
                  onChange(on ? chosen.filter((id) => id !== option.id) : [...chosen, option.id])
                }
                type="button"
              >
                {option.label}
              </button>
            );
          })}
        </div>
      );
    }

    case 'user':
      return (
        <select
          aria-label={field.name}
          className={inputClass}
          onChange={(event) => onChange(event.target.value || null)}
          value={text}
        >
          <option value="">Nobody</option>
          {members.map((member) => (
            <option key={member.userId} value={member.userId}>
              {member.name}
            </option>
          ))}
        </select>
      );

    default:
      return <span className="text-tertiary text-xs">Set through the API or an import.</span>;
  }
}

/** A text box that writes when you leave it, and follows the server when you are not in it. */
function BlurInput({
  value,
  onCommit,
  ariaLabel,
  multiline = false,
  type = 'text',
}: {
  value: string;
  onCommit: (next: string) => void;
  ariaLabel: string;
  multiline?: boolean;
  type?: string;
}) {
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);

  useEffect(() => {
    if (!focused.current) setDraft(value);
  }, [value]);

  const common = {
    'aria-label': ariaLabel,
    className: cn(inputClass, multiline && 'min-h-16 resize-y'),
    onBlur: () => {
      focused.current = false;
      if (draft !== value) onCommit(draft);
    },
    onFocus: () => {
      focused.current = true;
    },
    value: draft,
  };

  return multiline ? (
    <textarea {...common} onChange={(event) => setDraft(event.target.value)} />
  ) : (
    <input
      {...common}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') (event.target as HTMLInputElement).blur();
      }}
      type={type}
    />
  );
}

function localInputValue(date: Date): string {
  if (Number.isNaN(date.getTime())) return '';
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

// The details panel's control style: a value until pointed at, then a control.
const inputClass =
  'h-8 min-w-0 w-full rounded-md border border-transparent bg-transparent px-2 text-primary text-sm outline-none transition-colors duration-fast ease-out hover:border-border-subtle hover:bg-hover focus:border-border-accent focus:bg-surface';
