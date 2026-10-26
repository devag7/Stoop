'use client';

import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import { type FormEvent, useState } from 'react';
import { Labelled, Section, inputClass, textButton } from './shared';

const FIELD_KINDS = [
  { value: 'text', label: 'Text' },
  { value: 'long_text', label: 'Long text' },
  { value: 'number', label: 'Number' },
  { value: 'boolean', label: 'Yes or no' },
  { value: 'date', label: 'Date' },
  { value: 'datetime', label: 'Date and time' },
  { value: 'select', label: 'One from a list' },
  { value: 'multi_select', label: 'Several from a list' },
  { value: 'user', label: 'Person' },
  { value: 'url', label: 'Link' },
  { value: 'email', label: 'Email' },
] as const;

type FieldKind = (typeof FIELD_KINDS)[number]['value'];

/**
 * The machine key, derived from the name.
 *
 * Importers, the REST facade and the assistant address a field by key, so it
 * has to be stable and boring. Asking a person to invent `customer_tier` next to
 * "Customer tier" is asking them to type the same thing twice, differently.
 */
function keyFor(name: string): string {
  const key = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
  if (!key) return '';
  return /^[a-z]/.test(key) ? key : `f_${key}`;
}

export function Fields({
  canManage,
  projectId,
  workspaceId,
}: {
  canManage: boolean;
  projectId: string;
  workspaceId: string | undefined;
}) {
  const utils = trpc.useUtils();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<FieldKind>('text');
  const [options, setOptions] = useState('');
  const [everywhere, setEverywhere] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);

  const fields = trpc.customField.list.useQuery(
    { workspaceId, projectId },
    { enabled: Boolean(workspaceId) },
  );

  const refresh = async () => {
    await utils.customField.list.invalidate();
  };

  const create = trpc.customField.create.useMutation({
    onSuccess: async () => {
      setName('');
      setOptions('');
      await refresh();
    },
  });
  const update = trpc.customField.update.useMutation({ onSuccess: refresh });
  const remove = trpc.customField.delete.useMutation({
    onSuccess: async () => {
      setConfirming(null);
      await refresh();
    },
  });
  const reorder = trpc.customField.reorder.useMutation({ onSuccess: refresh });
  const error = create.error ?? update.error ?? remove.error ?? reorder.error;

  const listed = kind === 'select' || kind === 'multi_select';
  const optionLabels = options
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const key = keyFor(name);
  const ready = Boolean(workspaceId && name.trim() && key && (!listed || optionLabels.length > 0));

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!workspaceId || !ready) return;
    create.mutate({
      workspaceId,
      // Scoped to this project unless asked otherwise. A field one team needs
      // should not appear on every other team's tasks.
      ...(everywhere ? {} : { projectId }),
      key,
      name: name.trim(),
      kind,
      options: listed ? optionLabels.map((label) => ({ label })) : [],
    });
  }

  const definitions = fields.data?.definitions ?? [];
  // Order is kept per scope — this project's own fields, and the ones shared by
  // every project — so a move is one step within its own group, and the index
  // sent is a slot among those peers.
  const placeOf = (field: (typeof definitions)[number]) => {
    const peers = definitions.filter((entry) => entry.projectId === field.projectId);
    return { at: peers.findIndex((entry) => entry.id === field.id), count: peers.length };
  };

  const kindLabel = (value: string) =>
    FIELD_KINDS.find((entry) => entry.value === value)?.label ?? value;

  return (
    <Section
      title="Fields"
      description="Extra details a task can carry — a severity, a customer, a link to the design."
    >
      {fields.isPending ? (
        <Skeleton className="h-16 w-full" />
      ) : (fields.data?.definitions ?? []).length === 0 ? (
        <p className="text-tertiary text-xs">No fields yet. Tasks have the built-in ones only.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {(fields.data?.definitions ?? []).map((field) => (
            <li className="flex flex-col gap-1" key={field.id}>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  aria-label={`Name of ${field.name}`}
                  className={cn(inputClass, 'min-w-40 flex-1')}
                  defaultValue={field.name}
                  disabled={!canManage}
                  onBlur={(event) => {
                    const next = event.target.value.trim();
                    if (workspaceId && next && next !== field.name) {
                      update.mutate({ workspaceId, id: field.id, name: next });
                    }
                  }}
                />
                <span className="text-2xs text-tertiary">{kindLabel(field.kind)}</span>
                <span className="text-2xs text-tertiary">
                  {field.projectId ? 'This project' : 'Every project'}
                </span>
                {canManage
                  ? (() => {
                      const { at, count } = placeOf(field);
                      return (
                        <span className="flex items-center">
                          <button
                            aria-label={`Move ${field.name} up`}
                            className={textButton}
                            disabled={at <= 0 || reorder.isPending}
                            onClick={() =>
                              workspaceId &&
                              reorder.mutate({ workspaceId, id: field.id, index: at - 1 })
                            }
                            type="button"
                          >
                            ↑
                          </button>
                          <button
                            aria-label={`Move ${field.name} down`}
                            className={textButton}
                            disabled={at === -1 || at >= count - 1 || reorder.isPending}
                            onClick={() =>
                              workspaceId &&
                              reorder.mutate({ workspaceId, id: field.id, index: at + 1 })
                            }
                            type="button"
                          >
                            ↓
                          </button>
                        </span>
                      );
                    })()
                  : null}
                <label className="flex items-center gap-1 text-2xs text-secondary">
                  <input
                    checked={field.isRequired}
                    disabled={!canManage || update.isPending}
                    onChange={(event) =>
                      workspaceId &&
                      update.mutate({
                        workspaceId,
                        id: field.id,
                        isRequired: event.target.checked,
                      })
                    }
                    type="checkbox"
                  />
                  Required
                </label>
                {/*
                  Two steps. Deleting a field destroys every answer stored under
                  it, and an answer means nothing once the field that typed it is
                  gone — there is no restoring it afterwards.
                */}
                {confirming === field.id ? (
                  <>
                    <button
                      className="rounded-md bg-danger px-2 py-1 font-medium text-2xs text-on-accent disabled:opacity-50"
                      disabled={remove.isPending}
                      onClick={() =>
                        workspaceId && remove.mutate({ workspaceId, id: field.id, confirm: true })
                      }
                      type="button"
                    >
                      Delete with its values
                    </button>
                    <button
                      className={textButton}
                      onClick={() => setConfirming(null)}
                      type="button"
                    >
                      Keep
                    </button>
                  </>
                ) : (
                  <button
                    className={cn(textButton, 'hover:text-danger')}
                    disabled={!canManage}
                    onClick={() => setConfirming(field.id)}
                    type="button"
                  >
                    Delete…
                  </button>
                )}
              </div>
              {field.options.length > 0 ? (
                <div className="flex flex-wrap gap-1 pl-1">
                  {field.options.map((option) => (
                    <span
                      className="rounded-full border border-border-subtle px-2 py-px text-2xs text-secondary"
                      key={option.id}
                    >
                      {option.label}
                    </span>
                  ))}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {canManage ? (
        <form className="flex flex-col gap-2" onSubmit={submit}>
          <div className="flex flex-wrap items-end gap-2">
            <Labelled label="New field">
              <input
                className={inputClass}
                maxLength={120}
                onChange={(event) => setName(event.target.value)}
                placeholder="Severity"
                value={name}
              />
            </Labelled>
            <Labelled label="Kind">
              <select
                className={inputClass}
                onChange={(event) => setKind(event.target.value as FieldKind)}
                value={kind}
              >
                {FIELD_KINDS.map((entry) => (
                  <option key={entry.value} value={entry.value}>
                    {entry.label}
                  </option>
                ))}
              </select>
            </Labelled>
            <label className="flex items-center gap-1.5 py-1.5 text-secondary text-xs">
              <input
                checked={everywhere}
                onChange={(event) => setEverywhere(event.target.checked)}
                type="checkbox"
              />
              Every project
            </label>
            <Button disabled={!ready} loading={create.isPending} size="sm" type="submit">
              Add field
            </Button>
          </div>
          {listed ? (
            <Labelled label="Choices, one per line">
              <textarea
                className={cn(inputClass, 'min-h-20')}
                onChange={(event) => setOptions(event.target.value)}
                placeholder={'Low\nMedium\nHigh'}
                value={options}
              />
            </Labelled>
          ) : null}
        </form>
      ) : null}

      {error ? <p className="text-danger text-xs">{error.message}</p> : null}
    </Section>
  );
}
