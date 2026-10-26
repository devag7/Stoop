'use client';

import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import { type FormEvent, useState } from 'react';
import { Labelled, Section, inputClass, textButton } from './shared';

export function Labels({ workspaceId }: { workspaceId: string | undefined }) {
  const utils = trpc.useUtils();
  const [name, setName] = useState('');
  const [color, setColor] = useState('#36c5f0');

  const labels = trpc.label.list.useQuery({ workspaceId }, { enabled: Boolean(workspaceId) });

  const refresh = async () => {
    await Promise.all([utils.label.list.invalidate(), utils.workItem.list.invalidate()]);
  };

  const create = trpc.label.create.useMutation({
    onSuccess: async () => {
      setName('');
      await refresh();
    },
  });
  const update = trpc.label.update.useMutation({ onSuccess: refresh });
  const remove = trpc.label.delete.useMutation({ onSuccess: refresh });
  const error = create.error ?? update.error ?? remove.error;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!workspaceId || !name.trim()) return;
    // Workspace-wide rather than per project, so a "bug" label means the same
    // thing on every board and a filter by it works across all of them.
    create.mutate({ workspaceId, name: name.trim(), color });
  }

  return (
    <Section
      title="Labels"
      description="Shared across the workspace, so a label means the same thing on every board."
    >
      {labels.isPending ? (
        <Skeleton className="h-16 w-full" />
      ) : (
        <ul className="flex flex-col gap-1.5">
          {(labels.data?.labels ?? []).map((label) => (
            <li className="flex items-center gap-2" key={label.id}>
              <input
                aria-label={`Colour of ${label.name}`}
                className="h-7 w-8 cursor-pointer rounded border border-border-subtle bg-surface p-0.5"
                defaultValue={label.color ?? '#6b7280'}
                onBlur={(event) =>
                  workspaceId &&
                  event.target.value !== label.color &&
                  update.mutate({ workspaceId, id: label.id, color: event.target.value })
                }
                type="color"
              />
              <input
                aria-label={`Name of ${label.name}`}
                className={cn(inputClass, 'flex-1')}
                defaultValue={label.name}
                onBlur={(event) => {
                  const next = event.target.value.trim();
                  if (workspaceId && next && next !== label.name) {
                    update.mutate({ workspaceId, id: label.id, name: next });
                  }
                }}
              />
              <button
                className={cn(textButton, 'hover:text-danger')}
                disabled={remove.isPending}
                onClick={() => workspaceId && remove.mutate({ workspaceId, id: label.id })}
                type="button"
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}

      <form className="flex flex-wrap items-end gap-2" onSubmit={submit}>
        <input
          aria-label="New label colour"
          className="h-8 w-9 cursor-pointer rounded border border-border-subtle bg-surface p-0.5"
          onChange={(event) => setColor(event.target.value)}
          type="color"
          value={color}
        />
        <Labelled label="New label">
          <input
            className={inputClass}
            maxLength={120}
            onChange={(event) => setName(event.target.value)}
            placeholder="customer-reported"
            value={name}
          />
        </Labelled>
        <Button disabled={!name.trim()} loading={create.isPending} size="sm" type="submit">
          Add label
        </Button>
      </form>

      {error ? <p className="text-danger text-xs">{error.message}</p> : null}
    </Section>
  );
}

/* -------------------------------------------------------------------------- */
